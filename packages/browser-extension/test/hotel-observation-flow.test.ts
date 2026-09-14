import test from 'node:test';
import assert from 'node:assert/strict';
import {performHiltonObservation} from '../src/hotel/observation-flow.js';
import {hotelAccountProof} from '../src/hotel/proof.js';
import {hiltonObservationPage} from '../src/hotel/observation-page.js';
import {hiltonPage} from '../src/hotel/page.js';
import type {HotelBrowserApi,HotelTab} from '../src/hotel/tabs.js';
import {observationRequest,observationResult} from './hotel-observation-fixtures.js';

// Browser API doubles only. Page interaction/real extension execution is a
// separate, currently deferred acceptance prerequisite.
async function fixture(){
 const member='123456789',request=structuredClone(observationRequest);request.expected=await hotelAccountProof(request.expected.salt,member);
 const tabs=new Map<number,HotelTab>([[1,{id:1,url:'https://unrelated.example/',windowId:1}]]),created=new Set<(tab:HotelTab)=>void>();
 let next=2,identity=member,documentId='document-a',reads=0,captures=0;
 const calls:{create:unknown[];update:unknown[];target:unknown[]}={create:[],update:[],target:[]};
 const controller=new AbortController(),hooks={afterCapture:()=>{},beforeIdentity:(_read:number)=>{},capture:async()=>({outcome:'captured' as const,evidence:observationResult().evidence})};
 const api:HotelBrowserApi={
  permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>{throw Error('Must not focus');}},
  tabs:{onCreated:{addListener:fn=>{created.add(fn);},removeListener:fn=>{created.delete(fn);}},
   create:async options=>{calls.create.push(options);const tab={id:next++,...options};tabs.set(tab.id,tab);return tab;},
   update:async(id,options)=>{calls.update.push(options);assert.equal(options.active,undefined);const tab=tabs.get(id)!;Object.assign(tab,options);return {...tab};},
   get:async id=>({...tabs.get(id)!}),query:async()=>[...tabs.values()],remove:async id=>{tabs.delete(id);}},
  scripting:{executeScript:async<T>(options:Parameters<HotelBrowserApi['scripting']['executeScript']>[0])=>{
   calls.target.push(options.target);
   if(options.func===hiltonPage){hooks.beforeIdentity(++reads);return [{documentId,result:(identity?{state:'authenticated',identity}:{state:'signed-out'}) as T}];}
   if(options.func===hiltonObservationPage){
    captures++;assert.deepEqual(options.args.slice(0,2),[request.stay,member]);assert.deepEqual(options.target.documentIds,['document-a']);
    const result=await hooks.capture();hooks.afterCapture();return [{documentId,result:result as T}];
   }
   return [{documentId,result:'ready' as T}];
  }},
  runtime:{id:'extension',getURL:file=>'chrome-extension://extension/'+file,onMessage:{addListener:()=>{},removeListener:()=>{}}},
 };
 return {api,request,tabs,created,calls,hooks,controller,identity:(value:string)=>{identity=value;},document:(value:string)=>{documentId=value;},captures:()=>captures,reads:()=>reads,run:()=>performHiltonObservation(request,api,controller.signal)};
}

test('observation reuses one inactive owned tab and verifies current identity before and after capture',async()=>{
 const f=await fixture();f.hooks.afterCapture=()=>{f.tabs.set(10,{id:10,openerTabId:2});f.tabs.set(11,{id:11,openerTabId:10});f.tabs.set(12,{id:12,openerTabId:1});};
 const result=await f.run();assert.equal(result.result.outcome,'captured');assert.equal(result.cleanupComplete,true);
 assert.equal(f.captures(),1);assert.equal(f.reads(),4);assert.equal(f.calls.create.length,1);
 assert.deepEqual(f.calls.create,[{windowId:1,url:'about:blank',active:false}]);
 assert.deepEqual(f.calls.update,[{url:'https://www.hilton.com/en/hilton-honors/login/'},{url:'https://www.hilton.com/en/locations/usa/florida/miami/'}]);
 assert.deepEqual([...f.tabs.keys()],[1,12]);assert.equal(f.created.size,0);assert.equal(JSON.stringify(result).includes('123456789'),false);
});

test('account changes before interaction or after capture discard all evidence and close owned tabs',async()=>{
 for(const [read,identity,outcome] of [[1,'987654321','identity-mismatch'],[3,'','signed-out'],[4,'987654321','identity-mismatch']] as const){
  const f=await fixture();f.hooks.beforeIdentity=count=>{if(count===read)f.identity(identity);};
  const result=await f.run();assert.equal(result.result.outcome,outcome);assert.equal(result.result.evidence,null);assert.equal(result.cleanupComplete,true);
  assert.equal(f.captures(),read===4?1:0);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});

test('document replacement, wrong origin and stale query cannot release captured evidence',async()=>{
 for(const scenario of ['document','origin','query'] as const){
  const f=await fixture();f.hooks.afterCapture=()=>{if(scenario==='document')f.document('document-b');if(scenario==='origin')f.tabs.get(2)!.url='https://unrelated.example/';};
  if(scenario==='query')f.hooks.capture=async()=>{const result=observationResult();result.evidence!.navigation.checkIn='2099-11-22';return {outcome:'captured',evidence:result.evidence};};
  const result=await f.run();assert.equal(result.result.evidence,null);assert.ok(['site-changed','capture-unavailable'].includes(result.result.outcome));assert.equal(result.cleanupComplete,true);assert.equal(f.captures(),1);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});

test('cancel during page capture closes owned tabs and cleanup failure overrides any evidence',async()=>{
 const f=await fixture();f.hooks.capture=async()=>{f.controller.abort();return new Promise(()=>{});};
 const cancelled=await f.run();assert.equal(cancelled.result.outcome,'cancelled');assert.equal(cancelled.result.evidence,null);assert.equal(cancelled.cleanupComplete,true);assert.deepEqual([...f.tabs.keys()],[1]);
 const failed=await fixture();failed.api.tabs.remove=async()=>{throw Error('synthetic close failure');};const result=await failed.run();assert.equal(result.cleanupComplete,false);assert.equal(result.result.outcome,'cleanup-failed');assert.equal(result.result.evidence,null);
});

test('past stays fail before constructing tab ownership or touching the browser',async()=>{
 const f=await fixture();f.request.stay.checkIn='2000-01-01';f.request.stay.checkOut='2000-01-02';
 f.api.tabs.onCreated.addListener=()=>{throw Error('Browser I/O before validation');};
 await assert.rejects(f.run(),{reason:'site-changed'});assert.equal(f.calls.create.length,0);
});
