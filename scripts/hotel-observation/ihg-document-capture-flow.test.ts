import test from 'node:test';
import assert from 'node:assert/strict';
import {hotelAccountProof} from '../../packages/browser-extension/src/hotel/proof.js';
import {ihgHomeURL,ihgAccountDocument,ihgAccountPage} from '../../packages/browser-extension/src/hotel/ihg-account-page.js';
import {ihgArmDocumentCapture} from '../../packages/browser-extension/src/hotel/ihg-document-capture.js';
import {ihgCaptureObserver,type IhgCaptureSnapshot} from '../../packages/browser-extension/src/hotel/ihg-capture-observer.js';
import type {HotelBrowserApi,HotelTab} from '../../packages/browser-extension/src/hotel/tabs.js';
import {performIhgDocumentCaptureAcceptance,validIhgDocumentCaptureAcceptanceRequest,validIhgDocumentCaptureAcceptanceResult} from './ihg-document-capture-flow.js';

const query={destination:'Miami, FL, USA',checkIn:'2099-11-23',checkOut:'2099-11-26',adults:2,rooms:1 as const,children:0 as const,currency:'USD' as const};
const snapshot:IhgCaptureSnapshot={state:'watching',installedMs:10,truncated:false,observations:[
 {id:1,transport:'fetch',endpoint:'hotel-info',origin:'https://api.ihg.com',method:'POST',state:'projected',status:200,startedMs:20,durationMs:2,startDate:null,endDate:null,hotelCount:2,hotelCodes:['MIAMM','TEST1'],productCount:null},
 {id:2,transport:'fetch',endpoint:'offers',origin:'https://api.ihg.com',method:'POST',state:'projected',status:200,startedMs:21,durationMs:3,startDate:query.checkIn,endDate:query.checkOut,hotelCount:2,hotelCodes:['TEST1','TEST2'],productCount:5},
]};

async function fixture(){
 const identity='synthetic-ihg-uid',expected=await hotelAccountProof('a'.repeat(64),identity),request={source:'ihg' as const,profile:'synthetic',nonce:'1'.repeat(32),expected,query};
 const tabs=new Map<number,HotelTab>([[1,{id:1,windowId:1,url:'https://unrelated.example/',active:true}]]),created=new Set<(tab:HotelTab)=>void>();let next=2,documentId='account-a',registered=0,unregistered=0,accountReads=0;
 const api:any={
  permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},
  tabs:{onCreated:{addListener:(fn:any)=>created.add(fn),removeListener:(fn:any)=>created.delete(fn)},create:async(options:any)=>{const tab={id:next++,windowId:1,status:'complete',...options};tabs.set(tab.id,tab);return {...tab};},update:async(id:number,options:any)=>{const tab=tabs.get(id)!;Object.assign(tab,options);if(options.url){tab.pendingUrl=undefined;tab.status='complete';documentId=options.url===ihgHomeURL?(accountReads?'account-b':'account-a'):'results-a';}return {...tab};},get:async(id:number)=>{const tab=tabs.get(id);if(!tab)throw Error(`No tab with id: ${id}.`);return {...tab};},query:async()=>{throw Error('must not enumerate user tabs');},remove:async(id:number)=>{tabs.delete(id);}},
  scripting:{registerContentScripts:async()=>{registered++;},unregisterContentScripts:async()=>{unregistered++;},executeScript:async(options:any)=>{
   let result:unknown;
   if(options.func===ihgAccountDocument)result='ready';
   else if(options.func===ihgAccountPage){accountReads++;result={state:'authenticated',identity};}
   else if(options.func===ihgArmDocumentCapture)result=true;
   else if(options.func===ihgCaptureObserver)result=options.args[0]==='stop'?{...snapshot,state:'stopped'}:snapshot;
   else result=true;
   return [{documentId,result}];
  }},runtime:{id:'extension',getURL:(value:string)=>'chrome-extension://extension/'+value,onMessage:{addListener:()=>{},removeListener:()=>{}}},
 } as HotelBrowserApi&{scripting:any};
 return {api,tabs,request,counts:()=>({registered,unregistered,accountReads,created:created.size})};
}

test('request and reduced result protocols reject extra fields and price claims',async()=>{
 const f=await fixture();assert.equal(validIhgDocumentCaptureAcceptanceRequest(f.request),true);assert.equal(validIhgDocumentCaptureAcceptanceRequest({...f.request,price:100}),false);
 const result=await performIhgDocumentCaptureAcceptance(f.request,f.api,new AbortController().signal);
 assert.equal(validIhgDocumentCaptureAcceptanceResult(result,f.request),true);assert.equal(JSON.stringify(result).includes('price'),false);assert.equal(JSON.stringify(result).includes('synthetic-ihg-uid'),false);
});

test('one owned inactive tab is captured, re-proved and removed with mandatory unregister',async()=>{
 const f=await fixture(),result=await performIhgDocumentCaptureAcceptance(f.request,f.api,new AbortController().signal);
 assert.equal(result.outcome,'captured');assert.equal(result.phase,'completed');assert.equal(result.cleanupComplete,true);assert.deepEqual(result.correlation?.pairedHotelCodes,['TEST1']);
 assert.deepEqual([...f.tabs.keys()],[1]);assert.deepEqual(f.counts(),{registered:1,unregistered:1,accountReads:2,created:0});
});

test('unregister failure discards otherwise valid evidence and reports cleanup failure',async()=>{
 const f=await fixture();f.api.scripting.unregisterContentScripts=async()=>{throw Error('blocked');};const result=await performIhgDocumentCaptureAcceptance(f.request,f.api,new AbortController().signal);
 assert.deepEqual({outcome:result.outcome,phase:result.phase,cleanupComplete:result.cleanupComplete,snapshot:result.snapshot,correlation:result.correlation},{outcome:'cleanup-failed',phase:'cleanup',cleanupComplete:false,snapshot:null,correlation:null});assert.deepEqual([...f.tabs.keys()],[1]);
});

test('final identity drift is terminal and still unregisters and closes only the owned tab',async()=>{
 const f=await fixture();let reads=0;const original=f.api.scripting.executeScript;f.api.scripting.executeScript=async(options:any)=>options.func===ihgAccountPage&&++reads===2?[{documentId:'account-b',result:{state:'authenticated',identity:'different'}}]:original(options);
 const result=await performIhgDocumentCaptureAcceptance(f.request,f.api,new AbortController().signal);assert.equal(result.outcome,'identity-mismatch');assert.equal(result.phase,'final-account');assert.equal(result.cleanupComplete,true);assert.equal(result.correlation,null);assert.deepEqual([...f.tabs.keys()],[1]);assert.equal(f.counts().unregistered,1);
});

test('an owned tab becoming active stops before capture evidence is accepted',async()=>{
 const f=await fixture(),update=f.api.tabs.update;f.api.tabs.update=async(id:number,options:any)=>{const tab=await update(id,options);if(typeof options.url==='string'&&options.url.includes('/find-hotels/hotel-search'))f.tabs.get(id)!.active=true;return tab;};
 const result=await performIhgDocumentCaptureAcceptance(f.request,f.api,new AbortController().signal);assert.equal(result.outcome,'site-changed');assert.equal(result.phase,'capture');assert.equal(result.cleanupComplete,true);assert.equal(result.snapshot,null);assert.equal(result.correlation,null);assert.deepEqual([...f.tabs.keys()],[1]);
});
