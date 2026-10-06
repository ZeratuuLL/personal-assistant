import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceIhgEntryStability,advanceIhgLoadingInjectionFailures,classifyIhgProbeTab,readIhgProbeDocument,settleIhgEntryPin,type IhgDocumentGuardRead,type IhgProbePin} from './ihg-native-probe-flow.js';
import {HotelFlowError,type HotelBrowserApi} from '../../packages/browser-extension/src/hotel/tabs.js';

const pin=(href='https://www.ihg.com/hotels/us/en/reservation',documentId='doc-1'):IhgProbePin=>({href,documentId,epoch:0});

test('tab readiness permits guarded injection during loading and after completion',()=>{
 const href=pin().href;
 assert.deepEqual(classifyIhgProbeTab({status:'loading'}),{state:'pending'});
 assert.deepEqual(classifyIhgProbeTab({url:href,status:'loading'}),{state:'usable',href,status:'loading'});
 assert.deepEqual(classifyIhgProbeTab({url:href,status:'complete'}),{state:'usable',href,status:'complete'});
 assert.deepEqual(classifyIhgProbeTab({url:href,status:'complete',pendingUrl:href}),{state:'pending'});
 assert.deepEqual(classifyIhgProbeTab({url:'about:blank',status:'complete'}),{state:'pending'});
 for(const tab of [{status:'complete'},{},{url:'' as const,status:'loading'},{url:href},{url:href,status:'unloaded'},{url:'https://other.example/',status:'complete'},{url:href,status:'complete',pendingUrl:'https://other.example/'}])assert.deepEqual(classifyIhgProbeTab(tab),{state:'invalid'});
});

test('entry stability requires 250 ms on the exact href and document',()=>{
 let state=null,step=advanceIhgEntryStability(state,pin(),1000);state=step.state;assert.equal(step.stable,null);
 step=advanceIhgEntryStability(state,pin(),1249);assert.equal(step.stable,null);
 step=advanceIhgEntryStability(step.state,pin(),1250);assert.deepEqual(step.stable,pin());
});

test('pending, changed href and same-url document replacement reset the candidate',()=>{
 const first=advanceIhgEntryStability(null,pin(),1000);
 assert.deepEqual(advanceIhgEntryStability(first.state,null,1300),{state:null,stable:null});
 const changedHref=advanceIhgEntryStability(first.state,pin('https://www.ihg.com/hotels/us/en/reservation?changed=1'),1300);assert.equal(changedHref.stable,null);assert.equal(changedHref.state?.sinceMs,1300);
 const changedDocument=advanceIhgEntryStability(first.state,pin(undefined,'doc-2'),1300);assert.equal(changedDocument.stable,null);assert.equal(changedDocument.state?.pin.documentId,'doc-2');
});

test('repeated precommit absence never stabilizes and deadline remains bounded',async()=>{
 let reads=0;await assert.rejects(settleIhgEntryPin(async()=>{reads++;return null;},Date.now()+20,new AbortController().signal),/timeout/);assert.equal(reads,1);
});

test('settling succeeds only after the separated second sample and remains cancellable',async()=>{
 let reads=0;assert.deepEqual(await settleIhgEntryPin(async()=>{reads++;return pin();},Date.now()+1000,new AbortController().signal),pin());assert.equal(reads,2);
 const controller=new AbortController();controller.abort();await assert.rejects(settleIhgEntryPin(async()=>pin(),Date.now()+1000,controller.signal),/cancelled/);
});

test('a precommit missing/loading sample cannot stabilize but a later exact document can',async()=>{
 let reads=0;const settled=await settleIhgEntryPin(async()=>++reads===1?null:pin(),Date.now()+1500,new AbortController().signal);
 assert.deepEqual(settled,pin());assert.equal(reads,3);
});

test('a matching second read that completes after the entry deadline is never accepted',async()=>{
 let reads=0;await assert.rejects(settleIhgEntryPin(async()=>{reads++;if(reads===2)await new Promise(resolve=>setTimeout(resolve,100));return pin();},Date.now()+300,new AbortController().signal),/timeout/);assert.equal(reads,2);
});

function guardFixture(options:{injection?:'reject'|'empty'|'ready'|'loading'|'untrusted'|'malformed'|'timeout'|'cancelled';url?:string;pendingUrl?:string;status?:string;getReject?:boolean;missingUrl?:boolean}){
 const href='https://www.ihg.com/hotels/us/en/reservation';
 const api={tabs:{get:async()=>{if(options.getReject)throw Error('gone');return {id:1,status:options.status??'complete',...(options.missingUrl?{}:{url:options.url??href}),...(options.pendingUrl?{pendingUrl:options.pendingUrl}:{})};}},scripting:{executeScript:async()=>{if(options.injection==='reject')throw Error('lost document');if(options.injection==='timeout'||options.injection==='cancelled')throw new HotelFlowError(options.injection);if(options.injection==='empty')return [];if(options.injection==='malformed')return [{documentId:'doc-1',result:'unknown'}];return [{documentId:'doc-1',result:options.injection==='loading'?'loading':options.injection==='untrusted'?'untrusted':'ready'}];}}} as unknown as HotelBrowserApi;
 const read=async<T>(operation:Promise<T>)=>operation;return {api,href,read};
}

test('positive permitted navigation evidence converts only a lost old-document read to pending',async()=>{
 const changed='https://www.ihg.com/hotels/us/en/reservation?commit=1';
 for(const injection of ['reject','empty'] as const){let f=guardFixture({injection,url:changed});assert.deepEqual(await readIhgProbeDocument(f.api,1,f.href,f.read),{state:'pending',reason:'navigation'});f=guardFixture({injection,pendingUrl:f.href});assert.deepEqual(await readIhgProbeDocument(f.api,1,f.href,f.read),{state:'pending',reason:'navigation'});}
});

test('unexplained, unsafe and unavailable post-read states remain terminal',async()=>{
 const changed='https://www.ihg.com/hotels/us/en/reservation?commit=1';
 for(const options of [{injection:'reject' as const},{injection:'empty' as const},{injection:'reject' as const,url:'https://other.example/'},{injection:'reject' as const,getReject:true},{injection:'timeout' as const,pendingUrl:'https://www.ihg.com/hotels/us/en/reservation'},{injection:'cancelled' as const,pendingUrl:'https://www.ihg.com/hotels/us/en/reservation'},{injection:'ready' as const,missingUrl:true},{injection:'ready' as const,url:'malformed'},{injection:'untrusted' as const,status:'loading'},{injection:'malformed' as const,status:'loading'},{injection:'ready' as const,status:'unloaded'},{injection:'untrusted' as const,url:changed},{injection:'malformed' as const,url:changed},{injection:'untrusted' as const,pendingUrl:changed},{injection:'malformed' as const,pendingUrl:changed}]){const f=guardFixture(options);await assert.rejects(readIhgProbeDocument(f.api,1,f.href,f.read));}
});

test('only transient loading injection absence is retryable and its budget is finite',async()=>{
 for(const injection of ['reject','empty'] as const){const f=guardFixture({injection,status:'loading'});assert.deepEqual(await readIhgProbeDocument(f.api,1,f.href,f.read),{state:'pending',reason:'loading-injection'});}
 let failures=0;const transient:IhgDocumentGuardRead={state:'pending',reason:'loading-injection'};
 for(let i=0;i<10;i++)failures=advanceIhgLoadingInjectionFailures(failures,transient);
 assert.equal(failures,10);assert.throws(()=>advanceIhgLoadingInjectionFailures(failures,transient),/context-changed/);
 assert.equal(advanceIhgLoadingInjectionFailures(failures,{state:'pending',reason:'navigation'}),0);
 assert.equal(advanceIhgLoadingInjectionFailures(failures,{state:'settled',rows:[{result:'ready',documentId:'doc-1'}]}),0);
});

test('valid loading and ready guard evidence is accepted while the tab still loads',async()=>{
 for(const injection of ['loading','ready'] as const){const f=guardFixture({injection,status:'loading'});assert.equal((await readIhgProbeDocument(f.api,1,f.href,f.read)).state,'settled');}
});
