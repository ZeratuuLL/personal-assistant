import test from 'node:test';
import assert from 'node:assert/strict';
import {marriottResultsCatalogPage} from './marriott-results-catalog-page.js';
import {performMarriottResultsCatalog,validMarriottResultsCatalogRequest,validMarriottResultsCatalogResult,type MarriottResultsCatalogRequest} from './marriott-results-catalog-flow.js';
import {buildMarriottDirectResultsUrl} from '../../packages/browser-extension/src/hotel/marriott-public-query.js';
import {hotelEntryDocument} from '../../packages/browser-extension/src/hotel/tabs.js';
import type {HotelBrowserApi,HotelTab} from '../../packages/browser-extension/src/hotel/tabs.js';
const request:MarriottResultsCatalogRequest={source:'marriott',profile:'probe_test',query:{destination:'Miami',checkIn:'2099-11-23',checkOut:'2099-11-26',adults:2},nonce:'a'.repeat(32)};
const href=buildMarriottDirectResultsUrl(request.query)!;
const catalog=()=>({state:'ready' as const,entries:[],resourceEntryCount:0,excludedEntryCount:0,truncated:false,readyState:'complete' as const,observedAt:Date.now(),scriptCounts:{inline:0,external:0,json:0,nextData:0,flightPush:0,unexaminedInline:0},structure:{destinationControls:0,availabilityLinks:0},scanTruncated:{resources:false,scripts:false,links:false}});
function flowFixture(){
 const calls:string[]=[],measurements:{action:string;at:number;target:any}[]=[],targets:any[]=[],owned=new Map<number,HotelTab>();const user={id:91,url:'https://example.invalid/private'};let doc='original',listener:((tab:HotelTab)=>void)|undefined;
 const hooks={
  permission:async()=>true,windows:async()=>[{id:3,type:'normal'}],
  create:async()=>{const value={id:37,url:'about:blank'};owned.set(37,value);return value;},
  update:async()=>{const value={id:37,url:href+'&deviceType=desktop-web&view=list#/0/',status:'complete'};owned.set(37,value);return value;},
  get:async(id:number)=>({...owned.get(id)!}),
  pin:async()=>[{documentId:doc,result:'ready'}],
  page:async():Promise<any[]>=>[{documentId:doc,result:catalog()}],
  query:async()=>[user,...owned.values()],remove:async(id:number)=>{assert.notEqual(id,user.id);owned.delete(id);},
 };
 const api:HotelBrowserApi={
  permissions:{contains:async options=>{calls.push('permission');assert.deepEqual(options,{permissions:['scripting'],origins:['https://www.marriott.com/*']});return hooks.permission();}},
  windows:{getAll:async()=>{calls.push('windows');return hooks.windows();},update:async()=>{throw Error('No window focus');}},
  tabs:{onCreated:{addListener:fn=>{calls.push('listen');listener=fn;},removeListener:fn=>{assert.equal(fn,listener);calls.push('unlisten');}},create:async options=>{assert.deepEqual(options,{windowId:3,url:'about:blank',active:false});calls.push('create');return hooks.create();},update:async(id,options)=>{assert.equal(id,37);assert.deepEqual(options,{url:href});calls.push('navigate');return hooks.update();},get:async id=>{assert.equal(id,37);calls.push('get');return hooks.get(id);},query:async()=>{calls.push('query');return hooks.query();},remove:async id=>{calls.push('remove-'+id);return hooks.remove(id);}},
  scripting:{executeScript:async(options:any)=>{assert.equal(options.world,'ISOLATED');assert.equal(options.injectImmediately,true);assert.equal(options.target.tabId,37);targets.push(options.target);if(options.func===hotelEntryDocument){calls.push('pin');return hooks.pin() as any;}assert.equal(options.func,marriottResultsCatalogPage);assert.deepEqual(options.target.documentIds,['original']);assert.deepEqual(options.args,[href+'&deviceType=desktop-web&view=list#/0/']);calls.push('catalog');measurements.push({action:'catalog',at:Date.now(),target:options.target});return hooks.page() as any;}},
  runtime:{id:'extension',getURL:()=>{throw Error('No UI');},onMessage:{addListener:()=>{},removeListener:()=>{}}},
 };
 return {api,hooks,calls,measurements,targets,owned,replace:(next='replacement')=>{doc=next;},changeURL:()=>{owned.set(37,{id:37,url:href+'&changed=1'});},child:()=>{owned.set(38,{id:38,openerTabId:37});listener?.({id:38,openerTabId:37});},run:(signal=new AbortController().signal)=>performMarriottResultsCatalog(request,api,signal)};
}
async function flush(){for(let i=0;i<180;i++)await Promise.resolve();}
async function drive(t:any,f:ReturnType<typeof flowFixture>,signal?:AbortSignal){let done=false;const pending=f.run(signal).finally(()=>{done=true;});for(let i=0;i<325&&!done;i++){await flush();if(!done)t.mock.timers.tick(250);}assert.ok(done,'bounded flow must settle');const result=await pending;assert.ok(validMarriottResultsCatalogResult(result,request),JSON.stringify(result));return result;}


test('two guarded samples use one inactive owned page, original pin and only owned cleanup',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=flowFixture(),page=f.hooks.page;f.hooks.page=async()=>{f.child();return page();};const result=await drive(t,f);
 assert.equal(result.outcome,'cataloged');assert.equal(result.stage,'complete');assert.equal(result.cleanupComplete,true);assert.deepEqual(result.samples.map(s=>s.phase),['initial','late']);assert.equal(f.measurements.length,2);assert.equal(f.measurements[1]!.at,40000);assert.equal(f.calls.filter(v=>v==='pin').length,6);assert.equal(f.calls.filter(v=>v==='navigate').length,1);assert.ok(f.calls.includes('remove-37'));assert.ok(f.calls.includes('remove-38'));assert.equal(f.calls.includes('remove-91'),false);assert.equal(f.calls.at(-1),'unlisten');assert.doesNotMatch(JSON.stringify(result),/private|Miami|original/);
});
test('one-shot alarm wakes the same-document late sample, ignores other alarms and is cleared',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const schedule=globalThis.setTimeout;let delayed=false;
 t.mock.method(globalThis,'setTimeout',((callback:any,ms?:number,...args:any[])=>schedule(ms===30000&&!delayed?(delayed=true,()=>{}):callback,ms,...args)) as typeof setTimeout);
 const f=flowFixture(),listeners=new Set<(alarm:{name:string})=>void>(),created:{name:string;when:number}[]=[],cleared:string[]=[];
 f.api.alarms={create:async(name,options)=>{created.push({name,when:options.when});},clear:async name=>{cleared.push(name);return true;},onAlarm:{addListener:listener=>{listeners.add(listener);},removeListener:listener=>{listeners.delete(listener);}}};
 const pending=f.run();await flush();assert.equal(f.measurements.length,1);assert.equal(created.length,1);assert.equal(created[0]!.when,40000);
 for(const listener of listeners)listener({name:'hotel-reconnect'});await flush();assert.equal(f.measurements.length,1);
 t.mock.timers.tick(30000);await flush();assert.equal(f.measurements.length,1);
 for(const listener of listeners)listener({name:created[0]!.name});await flush();const result=await pending;
 assert.equal(result.outcome,'cataloged');assert.deepEqual(result.samples.map(sample=>sample.phase),['initial','late']);assert.deepEqual(cleared,[created[0]!.name]);assert.equal(listeners.size,0);
});
test('alarm wait cancellation removes its listener and clears the unique alarm',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=flowFixture(),controller=new AbortController(),listeners=new Set<(alarm:{name:string})=>void>(),created:string[]=[],cleared:string[]=[];
 f.api.alarms={create:async(name)=>{created.push(name);},clear:async name=>{cleared.push(name);return true;},onAlarm:{addListener:listener=>{listeners.add(listener);},removeListener:listener=>{listeners.delete(listener);}}};
 const pending=f.run(controller.signal);await flush();assert.equal(f.measurements.length,1);assert.equal(created.length,1);controller.abort();await flush();const result=await pending;
 assert.equal(result.outcome,'cancelled');assert.deepEqual(result.samples,[]);assert.deepEqual(cleared,created);assert.equal(listeners.size,0);assert.equal(result.cleanupComplete,true);
});
test('each sample is assigned only after its own unchanged-document guard and shape validation',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const phase of [1,2])for(const mode of ['document','url','malformed','rejected','context']){
  const f=flowFixture(),page=f.hooks.page;let n=0;f.hooks.page=async()=>{const rows=await page();if(++n!==phase)return rows;if(mode==='document')f.replace();if(mode==='url')f.changeURL();if(mode==='malformed')rows[0]!.result.secret='PRIVATE';if(mode==='rejected')throw Error('PRIVATE');if(mode==='context')rows[0]!.result={...catalog(),state:'context-changed',readyState:null,observedAt:null};return rows;};
  const result=await drive(t,f);assert.equal(result.outcome,mode==='malformed'?'invalid-response':mode==='rejected'?'network-error':'context-changed');assert.equal(result.samples.length,phase-1);assert.equal(f.measurements.length,phase);assert.equal(result.cleanupComplete,true);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
 }
});
test('late-wait overshoot preserves the guarded initial sample without renewing deadlines',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const jump of [38000,60000]){
  const f=flowFixture(),pending=f.run();await flush();assert.equal(f.measurements.length,1);t.mock.timers.tick(jump);await flush();const result=await pending;
  assert.equal(result.outcome,jump===38000?'insufficient-reserve':'timeout');assert.equal(result.stage,jump===38000?'late':'late-wait');assert.equal(result.samples.length,1);assert.equal(result.samples[0]!.phase,'initial');assert.equal(result.cleanupComplete,true);assert.equal(f.measurements.length,1);assert.ok(validMarriottResultsCatalogResult(result,request));
 }
});
test('hung first and late capture are bounded once; late replies cannot mutate returned evidence',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const phase of [1,2]){
  const f=flowFixture(),page=f.hooks.page;let n=0,resolve!:(v:any[])=>void;f.hooks.page=()=>++n===phase?new Promise(yes=>{resolve=yes;}):page();const pending=f.run();await flush();if(phase===2){t.mock.timers.tick(30000);await flush();}assert.equal(f.measurements.length,phase);t.mock.timers.tick(8000);await flush();const result=await pending;
  assert.equal(result.outcome,'timeout');assert.equal(result.stage,phase===1?'initial':'late');assert.equal(result.samples.length,phase-1);assert.equal(result.cleanupComplete,true);assert.ok(validMarriottResultsCatalogResult(result,request));const saved=JSON.stringify(result),count=f.calls.length;resolve([{documentId:'original',result:catalog()}]);await flush();assert.equal(JSON.stringify(result),saved);assert.equal(f.calls.length,count);
 }
});
test('external cancellation and failed cleanup clear even previously guarded samples',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const f=flowFixture(),controller=new AbortController(),pending=f.run(controller.signal);await flush();assert.equal(f.measurements.length,1);controller.abort();await flush();const cancelled=await pending;assert.equal(cancelled.outcome,'cancelled');assert.deepEqual(cancelled.samples,[]);assert.equal(cancelled.cleanupComplete,true);assert.ok(validMarriottResultsCatalogResult(cancelled,request));
 const broken=flowFixture();broken.hooks.remove=async()=>{throw Error('PRIVATE');};const failure=await drive(t,broken);assert.equal(failure.outcome,'cleanup-failed');assert.deepEqual(failure.samples,[]);assert.equal(failure.cleanupComplete,false);
});
test('missing permission/browser and invalid requests never create provider tabs',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});for(const mode of ['permission','browser']){const f=flowFixture();if(mode==='permission')f.hooks.permission=async()=>false;else f.hooks.windows=async()=>[];const result=await drive(t,f);assert.equal(result.outcome,mode==='permission'?'permission-required':'browser-required');assert.equal(f.calls.includes('create'),false);}
 const f=flowFixture();for(const value of [{...request,url:href},{...request,query:{...request.query,extra:1}},{...request,query:{...request.query,adults:0}},{...request,nonce:'bad'}]){assert.equal(validMarriottResultsCatalogRequest(value),false);await assert.rejects(performMarriottResultsCatalog(value as any,f.api,new AbortController().signal));}assert.deepEqual(f.calls,[]);
});
test('settling stays bounded and late blank creation is removed without navigation',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const missing=flowFixture();missing.hooks.get=async id=>({id,status:'loading'});const result=await drive(t,missing);assert.equal(result.outcome,'timeout');assert.equal(result.stage,'settle');assert.equal(result.samples.length,0);assert.equal(result.elapsedMs,8000);
 const f=flowFixture(),create=f.hooks.create,controller=new AbortController();let resolve!:(v:{id:number;url:string})=>void;f.hooks.create=()=>new Promise(yes=>{resolve=yes;});const pending=f.run(controller.signal);await flush();controller.abort();await flush();resolve(await create());await flush();const cancelled=await pending;assert.equal(cancelled.outcome,'cancelled');assert.equal(cancelled.cleanupComplete,true);assert.equal(f.owned.size,0);assert.equal(f.calls.includes('navigate'),false);
});
test('closed result rejects scope, sample order, counters, nonfinite times and false cleanup claims',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const good=await drive(t,flowFixture());
 for(const patch of [{unexpected:1},{elapsedMs:Infinity},{elapsedMs:-1},{elapsedMs:70001},{samples:[]},{stage:'late'},{cleanupComplete:false},{profile:'other'},{samples:[good.samples[1],good.samples[0]]},{samples:[{...good.samples[0],catalog:{...catalog(),secret:true}},good.samples[1]]}])assert.equal(validMarriottResultsCatalogResult({...good,...patch},request),false);
 assert.equal(validMarriottResultsCatalogResult({...good,outcome:'timeout'},request),false);assert.equal(validMarriottResultsCatalogResult({...good,outcome:'cancelled',stage:'cleanup'},request),false);
});
test('initial capture floor refuses injection after a delayed pre-guard leaves insufficient reserve',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let now=10000;t.mock.method(Date,'now',()=>now);
 const f=flowFixture(),get=f.hooks.get;let reads=0;f.hooks.get=async id=>{const value=await get(id);if(++reads===6)now=58000;return value;};
 const result=await f.run();assert.equal(result.outcome,'insufficient-reserve');assert.equal(result.stage,'initial');assert.deepEqual(result.samples,[]);assert.equal(f.measurements.length,0);assert.equal(result.cleanupComplete,true);assert.ok(validMarriottResultsCatalogResult(result,request));
});
