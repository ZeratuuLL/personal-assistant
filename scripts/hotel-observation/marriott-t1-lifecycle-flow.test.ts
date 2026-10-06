import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {hotelEntryDocument,type HotelBrowserApi,type HotelTab} from '../../packages/browser-extension/src/hotel/tabs.js';
import {buildMarriottDirectResultsUrl} from '../../packages/browser-extension/src/hotel/marriott-public-query.js';
import {marriottPublicPricePage} from '../../packages/browser-extension/src/hotel/marriott-public-price-page.js';
import {marriottLifecycleGuard,marriottLifecyclePage} from './marriott-lifecycle-page.js';
import {performMarriottT1Lifecycle} from './marriott-t1-lifecycle-flow.js';
import {validMarriottT1LifecycleRequest,validMarriottT1LifecycleResult,type MarriottT1LifecycleRequest} from './marriott-t1-lifecycle-protocol.js';

const request:MarriottT1LifecycleRequest={source:'marriott',profile:'probe_test',query:{destination:'Miami',checkIn:'2099-11-23',checkOut:'2099-11-26',adults:2},nonce:'a'.repeat(32)};
const href=buildMarriottDirectResultsUrl(request.query)!;
const page=()=>({state:'ready' as const,visibility:'hidden' as const,focused:false,readyState:'complete' as const,scriptCount:2,hiddenFrames:0,nextData:true,layout:{totalElements:10,nativeControls:2,visibleNativeControls:1,authExcludedControls:0,openShadowHosts:0,frames:0}});
const price=()=>({status:'ready' as const,destinationProof:'verified' as const,ratesParsed:true,readiness:{destination:'visible' as const,destinationHint:null,rateHint:null,wait:'not-needed' as const,waitMs:0,passes:1 as const},properties:[{name:'private name excluded',amount:120,reference:'https://www.marriott.com/search/availabilityCalendar.mi'}],failures:[],candidateCount:1,propertyCount:1,truncated:false,observedAt:Date.now(),initialResponseStatus:200});
const deniedPrice=()=>({status:'access-denied' as const,destinationProof:null,ratesParsed:false,readiness:{destination:'not-evaluated' as const,destinationHint:null,rateHint:null,wait:'not-needed' as const,waitMs:0,passes:1 as const},properties:[],failures:[],candidateCount:0,propertyCount:0,truncated:false,observedAt:Date.now(),initialResponseStatus:403});

function fixture(options:{removeFailure?:boolean;active?:boolean;guardDocument?:string;changedUrl?:boolean;equivalentUrl?:boolean;focusedPage?:boolean;malformedPrice?:boolean;hangPrice?:boolean}={}){
 const calls:string[]=[],owned=new Map<number,HotelTab>(),removed:number[]=[];const user:HotelTab={id:91,windowId:1,url:'https://example.invalid/private',active:true};let listener:((tab:HotelTab)=>void)|undefined,documentId='original',priceResolve:((rows:any[])=>void)|undefined;
 const guardedHref=options.equivalentUrl?href+'&deviceType=desktop-web&view=list#/0/':href;
 const api:HotelBrowserApi={
  permissions:{contains:async value=>{calls.push('permission');assert.deepEqual(value,{permissions:['scripting'],origins:['https://www.marriott.com/*']});return true;}},
  windows:{getAll:async value=>{calls.push('windows-getAll');assert.deepEqual(value,{windowTypes:['normal']});return [{id:1,type:'normal',focused:true,state:'normal'}];},update:async()=>{throw Error('window update forbidden');},create:async()=>{throw Error('window create forbidden');},remove:async()=>{throw Error('window remove forbidden');}},
  tabs:{
   onCreated:{addListener:fn=>{listener=fn;calls.push('listen-created');},removeListener:fn=>{assert.equal(fn,listener);calls.push('unlisten-created');}},
   onUpdated:{addListener:()=>{calls.push('listen-updated');},removeListener:()=>{calls.push('unlisten-updated');}},onRemoved:{addListener:()=>{calls.push('listen-removed');},removeListener:()=>{calls.push('unlisten-removed');}},
   create:async value=>{calls.push('tab-create');assert.deepEqual(value,{windowId:1,url:href,active:false});const tab:HotelTab={id:37,windowId:1,url:href,status:'complete',active:false};owned.set(37,tab);return {...tab};},
   update:async()=>{throw Error('tab update or activation forbidden');},
   get:async id=>{calls.push('tab-get');const tab=owned.get(id);if(!tab)throw Error(`No tab with id: ${id}.`);return {...tab,url:options.changedUrl?href+'&unexpected=1':options.equivalentUrl?guardedHref:tab.url,active:options.active===true};},
   query:async value=>{calls.push('tab-query');assert.deepEqual(value,{});return [user,...owned.values()].map(tab=>({...tab}));},
   remove:async id=>{calls.push('tab-remove-'+id);assert.notEqual(id,user.id);removed.push(id);if(!options.removeFailure)owned.delete(id);},
  },
  scripting:{executeScript:async(script:any)=>{
   assert.equal(script.target.tabId,37);assert.equal(script.world,'ISOLATED');assert.equal(script.injectImmediately,true);
   if(script.func===hotelEntryDocument){calls.push('pin');return [{documentId,result:'ready'}];}
   assert.deepEqual(script.target.documentIds,[documentId]);
   if(script.func===marriottLifecycleGuard){calls.push('guard');assert.deepEqual(script.args,[guardedHref]);return [{documentId:options.guardDocument??documentId,result:true}];}
   if(script.func===marriottLifecyclePage){calls.push('page');const value=page();if(options.focusedPage)value.focused=true;return [{documentId,result:value}];}
   if(script.func===marriottPublicPricePage){calls.push('price');assert.deepEqual(script.args,[guardedHref,request.query,request.query.destination,1,'snapshot',true]);if(options.hangPrice)return new Promise(resolve=>{priceResolve=resolve;});const value:any=price();if(options.malformedPrice)value.secret='private';return [{documentId,result:value}];}
   throw Error('unexpected script');
  }},runtime:{id:'extension',getURL:()=>{throw Error('no UI');},onMessage:{addListener:()=>{},removeListener:()=>{}}},
 };
 return {api,calls,owned,removed,child:()=>{const tab={id:38,windowId:1,openerTabId:37,url:'https://www.marriott.com/child',active:false};owned.set(38,tab);listener?.({...tab});},replace:(next='replacement')=>{documentId=next;},resolvePrice:()=>priceResolve?.([{documentId,result:price()}]),run:(signal=new AbortController().signal)=>performMarriottT1Lifecycle(request,api,signal)};
}
async function flush(){for(let index=0;index<160;index++)await Promise.resolve();}
async function drive(t:any,f=fixture()){let done=false;const pending=f.run().finally(()=>{done=true;});for(let index=0;index<700&&!done;index++){await flush();if(!done)t.mock.timers.tick(250);}assert.ok(done,'finite lifecycle must finish');const result=await pending;assert.ok(validMarriottT1LifecycleResult(result,request),JSON.stringify(result));return result;}

test('four alarm-horizon phases use one inactive existing-window tab and authoritative owned-tree cleanup',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=fixture();f.child();const result=await drive(t,f);
 assert.equal(result.outcome,'observed');assert.equal(result.stage,'complete');assert.deepEqual(result.samples.map(row=>row.phase),['plus-30s','plus-60s','plus-90s','plus-120s']);assert.equal(result.documentReplacements,0);assert.equal(result.samples.every(row=>row.tabActive===false&&row.page.focused===false),true);assert.equal(f.calls.filter(call=>call==='windows-getAll').length,1);assert.equal(f.calls.filter(call=>call==='tab-create').length,1);assert.equal(f.calls.filter(call=>call==='price').length,4);assert.deepEqual(new Set(f.removed),new Set([37,38]));assert.equal(f.owned.size,0);assert.doesNotMatch(JSON.stringify(result),/private name|Miami|original|marriott\.com/);
});

test('URL, activation, focus, and document drift fail closed before retaining the affected sample',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const [options,outcome] of [[{changedUrl:true},'context-changed'],[{active:true},'focus-or-activation'],[{focusedPage:true},'focus-or-activation'],[{guardDocument:'replacement'},'document-replaced']] as const){const result=await drive(t,fixture(options));assert.equal(result.outcome,outcome);assert.deepEqual(result.samples,[]);assert.equal(result.cleanupComplete,true);}
});

test('known presentation-only Marriott URL variants retain the pinned document',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const result=await drive(t,fixture({equivalentUrl:true}));assert.equal(result.outcome,'observed');assert.equal(result.samples.length,4);assert.equal(result.cleanupComplete,true);
});

test('refusal and malformed projections are bounded and sanitized',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const denied=fixture();const execute=denied.api.scripting.executeScript.bind(denied.api.scripting);denied.api.scripting.executeScript=async(options:any)=>options.func===marriottPublicPricePage?[{documentId:'original',result:deniedPrice()}]:execute(options);const refusal=await drive(t,denied);assert.equal(refusal.outcome,'refusal');assert.deepEqual(refusal.samples,[]);
 const malformed=await drive(t,fixture({malformedPrice:true}));assert.equal(malformed.outcome,'invalid-response');assert.deepEqual(malformed.samples,[]);assert.doesNotMatch(JSON.stringify(malformed),/private/);
});

test('cancellation bounds a hung projection and late completion cannot mutate the result',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=fixture({hangPrice:true}),controller=new AbortController(),pending=f.run(controller.signal);await flush();t.mock.timers.tick(31000);await flush();assert.equal(f.calls.includes('price'),true);controller.abort();await flush();const result=await pending;assert.equal(result.outcome,'cancelled');assert.equal(result.stage,'cleanup');assert.deepEqual(result.samples,[]);assert.equal(result.cleanupComplete,true);const saved=JSON.stringify(result);f.resolvePrice();await flush();assert.equal(JSON.stringify(result),saved);
});

test('cleanup failure is authoritative and removes all observations',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const result=await drive(t,fixture({removeFailure:true}));assert.equal(result.outcome,'cleanup-failed');assert.equal(result.stage,'cleanup');assert.equal(result.cleanupComplete,false);assert.deepEqual(result.samples,[]);assert.ok(validMarriottT1LifecycleResult(result,request));
});

test('strict validators reject expanded requests, evidence, and private result fields',()=>{
 assert.equal(validMarriottT1LifecycleRequest(request),true);for(const value of [{...request,tabId:1},{...request,nonce:'bad'},{...request,query:{...request.query,adults:0}}])assert.equal(validMarriottT1LifecycleRequest(value),false);
 const good={kind:'marriott-t1-lifecycle-v1',source:'marriott',profile:'probe_test',outcome:'observed',stage:'complete',elapsedMs:130000,samples:['plus-30s','plus-60s','plus-90s','plus-120s'].map((phase,index)=>({phase,elapsedMs:30000+index*30000,tabActive:false,page:page(),price:{status:'ready',ratesParsed:true,candidateCount:1,propertyCount:1,destinationProof:'verified',readiness:{destination:'visible',destinationHint:null,rateHint:null,wait:'not-needed',waitMs:0,passes:1},initialResponseStatus:200}})),documentReplacements:0,cleanupComplete:true};
 assert.equal(validMarriottT1LifecycleResult(good,request),true);assert.equal(validMarriottT1LifecycleResult({...good,secret:'private'},request),false);assert.equal(validMarriottT1LifecycleResult({...good,samples:[{...good.samples[0],tabActive:true},...good.samples.slice(1)]},request),false);assert.equal(validMarriottT1LifecycleResult({...good,samples:[...good.samples].reverse()},request),false);
});

test('temporary worker bundles independently without touching an installed extension',()=>{
 const built=buildSync({entryPoints:[fileURLToPath(new URL('./marriott-t1-lifecycle-worker.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});assert.equal(built.outputFiles.length,1);assert.ok(built.outputFiles[0]!.contents.length>0);
});
