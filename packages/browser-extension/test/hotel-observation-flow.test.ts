import test from 'node:test';
import assert from 'node:assert/strict';
import {performHiltonObservation} from '../src/hotel/observation-flow.js';
import {hotelAccountProof} from '../src/hotel/proof.js';
import {hiltonObservationPage} from '../src/hotel/observation-page.js';
import {hiltonPage,type HiltonInspection} from '../src/hotel/page.js';
import {HotelFlowError,type HotelBrowserApi,type HotelTab} from '../src/hotel/tabs.js';
import {observationMatchesRequest,observationControls,type HiltonObservationPageResult} from '../src/hotel/observation-protocol.js';
import {observationRequest,observationResult} from './hotel-observation-fixtures.js';

// Browser API doubles only. Page interaction/real extension execution is a
// separate, currently deferred acceptance prerequisite.
async function fixture(){
 const member='123456789',request=structuredClone(observationRequest);request.expected=await hotelAccountProof(request.expected.salt,member);
 const tabs=new Map<number,HotelTab>([[1,{id:1,url:'https://unrelated.example/',windowId:1}]]),created=new Set<(tab:HotelTab)=>void>();
 let next=2,identity=member,documentId='document-a',reads=0,documents=0,captures=0;
 const calls:{create:unknown[];update:unknown[];target:unknown[]}={create:[],update:[],target:[]};
 const controller=new AbortController(),hooks={afterCapture:()=>{},beforeIdentity:(_read:number)=>{},beforeDocument:(_read:number)=>{},inspection:():HiltonInspection=>identity?{state:'authenticated',identity}:{state:'signed-out'},capture:async():Promise<HiltonObservationPageResult>=>({outcome:'captured',evidence:observationResult().evidence})};
 const api:HotelBrowserApi={
  permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>{throw Error('Must not focus');}},
  tabs:{onCreated:{addListener:fn=>{created.add(fn);},removeListener:fn=>{created.delete(fn);}},
   create:async options=>{calls.create.push(options);const tab={id:next++,...options};tabs.set(tab.id,tab);return tab;},
   update:async(id,options)=>{calls.update.push(options);assert.equal(options.active,undefined);const tab=tabs.get(id)!;Object.assign(tab,options);return {...tab};},
   get:async id=>({...tabs.get(id)!}),query:async()=>[...tabs.values()],remove:async id=>{tabs.delete(id);}},
  scripting:{executeScript:async<T>(options:Parameters<HotelBrowserApi['scripting']['executeScript']>[0])=>{
   calls.target.push(options.target);
   if(options.func===hiltonPage){hooks.beforeIdentity(++reads);return [{documentId,result:hooks.inspection() as T}];}
   if(options.func===hiltonObservationPage){
    captures++;assert.deepEqual(options.args.slice(0,2),[request.stay,member]);assert.deepEqual(options.target.documentIds,['document-a']);
    const result=await hooks.capture();hooks.afterCapture();return [{documentId,result:result as T}];
   }
   hooks.beforeDocument(++documents);return [{documentId,result:'ready' as T}];
  }},
  runtime:{id:'extension',getURL:file=>'chrome-extension://extension/'+file,onMessage:{addListener:()=>{},removeListener:()=>{}}},
 };
 return {api,request,tabs,created,calls,hooks,controller,identity:(value:string)=>{identity=value;},document:(value:string)=>{documentId=value;},captures:()=>captures,reads:()=>reads,run:async()=>{const result=await performHiltonObservation(request,api,controller.signal);assert.equal(observationMatchesRequest(result.result,request),true);assert.equal(JSON.stringify(result).includes(member),false);return result;}};
}

test('observation reuses one inactive owned tab and verifies current identity before and after capture',async()=>{
 const f=await fixture();f.hooks.afterCapture=()=>{f.tabs.set(10,{id:10,openerTabId:2});f.tabs.set(11,{id:11,openerTabId:10});f.tabs.set(12,{id:12,openerTabId:1});};
 const result=await f.run();assert.equal(result.result.outcome,'captured');assert.equal(result.result.phase,'completed');assert.equal(Object.hasOwn(result.result,'stage'),false);assert.equal(result.cleanupComplete,true);
 assert.equal(f.captures(),1);assert.equal(f.reads(),4);assert.equal(f.calls.create.length,1);
 assert.deepEqual(f.calls.create,[{windowId:1,url:'about:blank',active:false}]);
 assert.deepEqual(f.calls.update,[{url:'https://www.hilton.com/en/hilton-honors/guest/my-account/'},{url:'https://www.hilton.com/en/locations/usa/florida/miami/'}]);
 assert.deepEqual([...f.tabs.keys()],[1,12]);assert.equal(f.created.size,0);assert.equal(JSON.stringify(result).includes('123456789'),false);
});

test('account changes before interaction or after capture discard all evidence and close owned tabs',async()=>{
 for(const [read,identity,outcome,phase] of [[1,'987654321','identity-mismatch','initial-account'],[2,'987654321','identity-mismatch','entry-account'],[3,'','signed-out','search-account'],[4,'987654321','identity-mismatch','final-account']] as const){
  const f=await fixture();f.hooks.beforeIdentity=count=>{if(count===read)f.identity(identity);};
  const result=await f.run();assert.equal(result.result.outcome,outcome);assert.equal(result.result.phase,phase);assert.equal(result.result.evidence,null);assert.equal(result.cleanupComplete,true);assert.equal(Object.hasOwn(result.result,'stage'),false);
  assert.equal(f.captures(),read===4?1:0);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});

test('site changes and account error stages identify each independent identity check',async()=>{
 for(const [read,phase] of [[1,'initial-account'],[2,'entry-account'],[3,'search-account'],[4,'final-account']] as const){
  const f=await fixture();f.hooks.beforeIdentity=count=>{if(count===read)f.hooks.inspection=()=>({state:'site-changed',stage:'native-config-unsupported'});};
  const result=await f.run();assert.equal(result.result.outcome,'site-changed');assert.equal(result.result.phase,phase);assert.equal(result.result.stage,'native-config-unsupported');assert.equal(result.result.evidence,null);assert.equal(result.cleanupComplete,true);
  assert.equal(f.captures(),read===4?1:0);assert.equal(f.calls.update.length,read===1?1:2);
 }
});

test('pending identity expiry preserves its last account stage at the failing phase',async t=>{
 let now=Date.now();t.mock.method(Date,'now',()=>now);
 for(const [read,phase] of [[1,'initial-account'],[2,'entry-account'],[3,'search-account'],[4,'final-account']] as const){
  const f=await fixture();f.hooks.beforeIdentity=count=>{if(count===read){now+=21000;f.hooks.inspection=()=>({state:'pending',stage:'native-config-pending'});}};
  const result=await f.run();assert.equal(result.result.outcome,'site-changed');assert.equal(result.result.phase,phase);assert.equal(result.result.stage,'native-config-pending');assert.equal(result.result.evidence,null);assert.equal(result.cleanupComplete,true);
 }
});

test('operation timeout retains the active phase and last pending account stage',async t=>{
 const f=await fixture(),setTimeoutOriginal=globalThis.setTimeout;let expire:()=>void=()=>assert.fail('Operation timer was not installed');
 t.mock.method(globalThis,'setTimeout',(callback:(...args:any[])=>void,delay?:number,...args:any[])=>{
  if(delay===120000)expire=()=>callback(...args);
  return setTimeoutOriginal(callback,delay,...args);
 });
 f.hooks.inspection=()=>({state:'pending',stage:'sdk-pending'});
 f.hooks.beforeIdentity=read=>{if(read===2)expire();};
 const result=await f.run();assert.equal(result.result.outcome,'timeout');assert.equal(result.result.phase,'initial-account');assert.equal(result.result.stage,'sdk-pending');assert.equal(result.result.evidence,null);assert.equal(result.cleanupComplete,true);
});

test('typed account timeout and cancellation preserve the existing stage',async()=>{
 const failed=await fixture();failed.hooks.beforeIdentity=read=>{if(read===2)throw new HotelFlowError('timeout','native-request-failed');};
 const result=await failed.run();assert.equal(result.result.outcome,'timeout');assert.equal(result.result.phase,'entry-account');assert.equal(result.result.stage,'native-request-failed');assert.equal(result.result.evidence,null);
 const cancelled=await fixture();cancelled.hooks.inspection=()=>({state:'pending',stage:'sdk-pending'});cancelled.hooks.beforeIdentity=read=>{if(read===2)cancelled.controller.abort();};
 const abort=await cancelled.run();assert.equal(abort.result.outcome,'cancelled');assert.equal(abort.result.phase,'initial-account');assert.equal(abort.result.stage,'sdk-pending');assert.equal(abort.result.evidence,null);
});

test('initialization, navigation, document pinning and controls have separate failure phases',async()=>{
 const permission=await fixture();permission.api.permissions.contains=async()=>false;
 const initialization=await permission.run();assert.equal(initialization.result.outcome,'permission-required');assert.equal(initialization.result.phase,'initialization');assert.equal(permission.calls.create.length,0);
 for(const [update,phase] of [[1,'home-navigation'],[2,'entry-navigation']] as const){
  const f=await fixture(),original=f.api.tabs.update;let updates=0;
  f.api.tabs.update=async(id,options)=>{if(++updates===update)throw new HotelFlowError('network-error');return original(id,options);};
  const result=await f.run();assert.equal(result.result.outcome,'network-error');assert.equal(result.result.phase,phase);assert.equal(result.cleanupComplete,true);assert.equal(f.captures(),0);
 }
 const document=await fixture();document.hooks.beforeDocument=read=>{if(read===5)throw new HotelFlowError('site-changed','document-discovery');};
 const pinned=await document.run();assert.equal(pinned.result.outcome,'site-changed');assert.equal(pinned.result.phase,'document-pinning');assert.equal(pinned.result.stage,'document-discovery');assert.equal(document.captures(),0);
 for(const outcome of ['interaction-unavailable','schema-unrecognized','access-denied','timeout'] as const){
  const f=await fixture();f.hooks.capture=async()=>({outcome,evidence:null});
  const result=await f.run();assert.equal(result.result.outcome,outcome);assert.equal(result.result.phase,'controls-capture');assert.equal(result.result.evidence,null);assert.equal(f.reads(),3);assert.equal(result.cleanupComplete,true);
 }
});

test('stale pending account stages clear after authentication and cannot leak into later failures',async()=>{
 const f=await fixture();f.hooks.beforeIdentity=read=>{if(read===1)f.hooks.inspection=()=>({state:'pending',stage:'sdk-pending'});else f.hooks.inspection=()=>({state:'authenticated',identity:'123456789'});};
 f.hooks.capture=async()=>({outcome:'interaction-unavailable',evidence:null});
 const result=await f.run();assert.equal(result.result.phase,'controls-capture');assert.equal(Object.hasOwn(result.result,'stage'),false);assert.equal(result.result.evidence,null);
 const unrecognized=await fixture();unrecognized.hooks.inspection=()=>({state:'site-changed',stage:'RAW_MEMBER_123456789'} as unknown as HiltonInspection);
 const rejected=await unrecognized.run();assert.equal(rejected.result.phase,'initial-account');assert.equal(rejected.result.outcome,'site-changed');assert.equal(Object.hasOwn(rejected.result,'stage'),false);
});

test('malformed captured results fail in controls/capture and cannot skip validation',async()=>{
 for(const value of [{outcome:'captured',evidence:null},{outcome:'interaction-unavailable',evidence:observationResult().evidence},{outcome:'captured',evidence:observationResult().evidence,identity:'123456789'},{outcome:'cleanup-failed',evidence:null},
  {outcome:'captured',evidence:observationResult().evidence,control:'submit-control'},
  {outcome:'interaction-unavailable',evidence:null,control:'RAW_MEMBER_123456789'},
  {outcome:'interaction-unavailable',evidence:null,control:'dates-open',stage:'sdk-pending'},
  {outcome:'site-changed',evidence:null,control:'dates-open'},
 ]){
  const f=await fixture();f.hooks.capture=async()=>value as HiltonObservationPageResult;
  const result=await f.run();assert.equal(result.result.outcome,'site-changed');assert.equal(result.result.phase,'controls-capture');assert.equal(result.result.evidence,null);assert.equal(f.reads(),3);assert.equal(Object.hasOwn(result.result,'control'),false);
 }
});

test('validated failed controls propagate without account stages and survive owned cleanup failure',async()=>{
 for(const control of observationControls)for(const cleanupFailed of [false,true]){
  const f=await fixture();f.hooks.capture=async()=>({outcome:'interaction-unavailable',evidence:null,control});
  if(cleanupFailed)f.api.tabs.remove=async()=>{throw Error('synthetic close failure');};
  const result=await f.run();assert.equal(result.result.outcome,cleanupFailed?'cleanup-failed':'interaction-unavailable');
  assert.equal(result.result.phase,cleanupFailed?'cleanup':'controls-capture');assert.equal(result.result.control,control);assert.equal(result.result.evidence,null);
  assert.equal(Object.hasOwn(result.result,'stage'),false);assert.equal(result.cleanupComplete,!cleanupFailed);assert.equal(f.captures(),1);assert.equal(f.reads(),3);
  if(!cleanupFailed)assert.deepEqual([...f.tabs.keys()],[1]);
 }
 const f=await fixture();f.hooks.capture=async()=>({outcome:'interaction-unavailable',evidence:null});
 assert.equal(Object.hasOwn((await f.run()).result,'control'),false,'legacy failure without a marker stays valid');
});

test('document replacement, wrong origin and stale query cannot release captured evidence',async()=>{
 for(const scenario of ['document','origin','query'] as const){
  const f=await fixture();f.hooks.afterCapture=()=>{if(scenario==='document')f.document('document-b');if(scenario==='origin')f.tabs.get(2)!.url='https://unrelated.example/';};
  if(scenario==='query')f.hooks.capture=async()=>{const result=observationResult();result.evidence!.navigation.destination=result.evidence!.dom.destinationText='Another city';return {outcome:'captured',evidence:result.evidence};};
  const result=await f.run();assert.equal(result.result.evidence,null);assert.ok(['site-changed','capture-unavailable'].includes(result.result.outcome));assert.equal(result.cleanupComplete,true);assert.equal(f.captures(),1);assert.deepEqual([...f.tabs.keys()],[1]);
  assert.equal(result.result.phase,scenario==='query'?'final-proof':'controls-capture');
 }
});

test('cancel during page capture closes owned tabs and cleanup failure overrides any evidence',async()=>{
 const f=await fixture();f.hooks.capture=async()=>{f.controller.abort();return new Promise(()=>{});};
 const cancelled=await f.run();assert.equal(cancelled.result.outcome,'cancelled');assert.equal(cancelled.result.phase,'controls-capture');assert.equal(cancelled.result.evidence,null);assert.equal(cancelled.cleanupComplete,true);assert.deepEqual([...f.tabs.keys()],[1]);
 const failed=await fixture();failed.api.tabs.remove=async()=>{throw Error('synthetic close failure');};const result=await failed.run();assert.equal(result.cleanupComplete,false);assert.equal(result.result.outcome,'cleanup-failed');assert.equal(result.result.phase,'cleanup');assert.equal(result.result.evidence,null);
 const account=await fixture();account.hooks.inspection=()=>({state:'site-changed',stage:'native-config-unsupported'});account.api.tabs.remove=async()=>{throw Error('synthetic close failure');};
 const cleanup=await account.run();assert.equal(cleanup.result.outcome,'cleanup-failed');assert.equal(cleanup.result.phase,'cleanup');assert.equal(cleanup.result.stage,'native-config-unsupported');assert.equal(cleanup.result.evidence,null);
});

test('past stays fail before constructing tab ownership or touching the browser',async()=>{
 const f=await fixture();f.request.stay.checkIn='2000-01-01';f.request.stay.checkOut='2000-01-02';
 f.api.tabs.onCreated.addListener=()=>{throw Error('Browser I/O before validation');};
 await assert.rejects(f.run(),{reason:'site-changed'});assert.equal(f.calls.create.length,0);
});
