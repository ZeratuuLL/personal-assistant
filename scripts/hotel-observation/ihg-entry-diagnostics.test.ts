import test from 'node:test';
import assert from 'node:assert/strict';
import {createEntryEvidence,validEntryEvidence,entryRoute} from './ihg-entry-diagnostics.js';
import {performIhgNativeProbe,readIhgProbeDocument,validIhgNativeProbeRequest,validIhgNativeProbeResult,parseIhgNativeProbeRun,type IhgNativeProbeRequest} from './ihg-native-probe-flow.js';
import {ihgAccountDocument} from '../../packages/browser-extension/src/hotel/ihg-account-page.js';
import {HotelFlowError,type HotelBrowserApi} from '../../packages/browser-extension/src/hotel/tabs.js';
const secret='SECRET_CANARY_credential_query_document';
const href='https://www.ihg.com/hotels/us/en/reservation?private='+secret;
const request:IhgNativeProbeRequest={source:'ihg',profile:'personal',nonce:'a'.repeat(32),mode:'entry-diagnostic'};
function fixture(options:{status?:string;url?:string;rows?:unknown;reject?:boolean;changeThird?:boolean;remove?:()=>void}={}){
 let calls=0;const removed:number[]=[];let gone=false;
 const forbidden=()=>{throw Error('forbidden side effect');};
 const api={permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:forbidden},tabs:{onCreated:{addListener(){},removeListener(){}},create:async(o:unknown)=>{assert.deepEqual(o,{windowId:1,url:'about:blank',active:false});return{id:2};},update:async()=>({id:2}),query:forbidden,get:async(id:number)=>{assert.equal(id,2);if(gone)throw Error('No tab with id: 2.');return{id:2,url:options.url??href,status:options.status??'loading'};},remove:async(id:number)=>{removed.push(id);options.remove?.();gone=true;}},scripting:{executeScript:async(o:{func:unknown;world:string})=>{assert.equal(o.func,ihgAccountDocument);assert.equal(o.world,'ISOLATED');calls++;if(options.reject)throw Error(secret);return options.rows??[{result:'ready',documentId:secret+(options.changeThird&&calls===3?'replacement':'')}];}},runtime:{id:'extension',getURL:forbidden,onMessage:{addListener:forbidden,removeListener(){}}},storage:{local:{get:forbidden,set:forbidden},session:{get:forbidden,set:forbidden}}} as unknown as HotelBrowserApi;
 return{api,removed,calls:()=>calls};
}
test('entry-only runs the shared guard/stability/repin and cannot reach query, account, capture or unrelated tabs',async()=>{
 const f=fixture(),out=await performIhgNativeProbe(request,f.api,new AbortController().signal);
 assert.equal(out.outcome,'entry-observed');assert.equal(f.calls(),3);assert.deepEqual(f.removed,[2]);assert.equal(out.queryVerified,false);assert.equal(out.entryState,null);assert.equal(out.lastForm,null);assert.deepEqual(out.captures,[]);assert.equal(out.entrySamples.length,12);assert.equal(validIhgNativeProbeResult(out,request),true);assert.equal(JSON.stringify(out).includes(secret),false);assert.ok(Object.isFrozen(out)&&Object.isFrozen(out.entrySamples[0]));
 for(const mutation of [{kind:'hotel-ihg-native-probe-v1'},{queryVerified:true},{lastForm:{}},{entryState:{}},{captures:[{}]},{mode:'native-query'},{extra:secret},{entrySamples:[{...out.entrySamples[0],route:secret}]},{entryDiagnostic:{stage:'tab-before',reason:secret,tabStatus:null,loadingFailures:0}}])assert.equal(validIhgNativeProbeResult({...out,...mutation},request),false);
});
test('request and wire envelopes are closed and disjoint',()=>{
 assert.ok(validIhgNativeProbeRequest(request));const {nonce,...wire}=request;assert.deepEqual(parseIhgNativeProbeRun({type:'probe-run',id:nonce,...wire}),request);
 for(const v of [{...request,query:{}},{...request,mode:undefined},{...request,extra:secret},{...request,mode:'native-query'}])assert.equal(validIhgNativeProbeRequest(v),false);
 assert.equal(parseIhgNativeProbeRun({type:'probe-run',id:nonce,...wire,query:{}}),null);
});

test('non-string probe modes are rejected at request and wire boundaries',()=>{
 const query={destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2,rooms:1,children:0,currency:'USD'};
 for(const mode of [['autocomplete-diagnostic'],{toString:()=> 'autocomplete-diagnostic'}]){
  assert.equal(validIhgNativeProbeRequest({source:'ihg',profile:'fixture',nonce:'a'.repeat(32),mode,query}),false);
  assert.equal(parseIhgNativeProbeRun({type:'probe-run',id:'a'.repeat(32),source:'ihg',profile:'fixture',mode,query}),null);
 }
});
test('pre-action replacement is terminal without a page action',async()=>{
 const f=fixture({changeThird:true}),out=await performIhgNativeProbe(request,f.api,new AbortController().signal);assert.equal(out.outcome,'context-changed');assert.equal(out.entryDiagnostic?.reason,'pin-changed');assert.deepEqual(f.removed,[2]);assert.equal(f.calls(),3);
});
test('before-read unsafe metadata is terminal and never injects',async()=>{
 for(const options of [{status:'unknown'},{url:'https://other.example/'+secret}]){const f=fixture(options),out=await performIhgNativeProbe(request,f.api,new AbortController().signal);assert.equal(out.outcome,'context-changed');assert.equal(out.entryDiagnostic?.stage,'tab-before');assert.equal(f.calls(),0);assert.equal(JSON.stringify(out).includes(secret),false);}
});
test('loading injection failures stop at the unchanged finite limit with bounded samples',async()=>{
 const f=fixture({reject:true}),out=await performIhgNativeProbe(request,f.api,new AbortController().signal);assert.equal(f.calls(),11);assert.equal(out.entryDiagnostic?.reason,'loading-failure-limit');assert.equal(out.entryDiagnostic?.loadingFailures,10);assert.equal(out.entrySamples.length,16);assert.equal(out.entrySamplesTruncated,true);assert.ok(validIhgNativeProbeResult(out,request));assert.equal(JSON.stringify(out).includes(secret),false);
});
test('cleanup failure and external cancellation preserve terminal entry evidence',async()=>{
 const controller=new AbortController(),f=fixture({url:'bad:'+secret,remove:()=>controller.abort()});const out=await performIhgNativeProbe(request,f.api,controller.signal);assert.equal(out.outcome,'cancelled');assert.equal(out.entryDiagnostic?.reason,'origin-or-path-rejected');assert.equal(out.cleanupComplete,true);
 const g=fixture({url:'bad:'+secret,remove:()=>{throw Error(secret);}}),failed=await performIhgNativeProbe(request,g.api,new AbortController().signal);assert.equal(failed.outcome,'cleanup-failed');assert.equal(failed.entryDiagnostic?.reason,'origin-or-path-rejected');assert.ok(validIhgNativeProbeResult(failed,request));
});
test('guard terminal branches emit finite reasons without raw evidence',async()=>{
 const cases:[unknown,string][]=[[[], 'rows-empty'],[[{result:'untrusted',documentId:secret}],'document-untrusted'],[[{result:secret}],'row-malformed'],[[{result:'ready'}],'document-id-missing'],[[{},{}],'rows-multiple']];
 for(const [rows,reason] of cases){const f=fixture({status:'complete',rows}),e=createEntryEvidence(Date.now());await assert.rejects(readIhgProbeDocument(f.api,2,href,async p=>p,e));const out=e.seal();assert.equal(out.entryDiagnostic?.reason,reason);assert.ok(validEntryEvidence(out));assert.equal(JSON.stringify(out).includes(secret),false);}
 const f=fixture({status:'complete',reject:true}),e=createEntryEvidence(Date.now());await assert.rejects(readIhgProbeDocument(f.api,2,href,async p=>p,e));assert.equal(e.seal().entryDiagnostic?.reason,'injection-rejected');
 for(const reason of ['cancelled','timeout'] as const){const e=createEntryEvidence(Date.now());await assert.rejects(readIhgProbeDocument(f.api,2,href,async p=>{void p.catch(()=>{});throw new HotelFlowError(reason);},e));assert.equal(e.seal().entryDiagnostic?.reason,reason==='timeout'?'deadline':reason);}
});
test('collector freezes the first terminal and rejects late completion, overflow and open enums',()=>{
 const e=createEntryEvidence(Date.now());for(let i=0;i<20;i++)e.sample({route:entryRoute(href)});e.terminal('rows-empty');e.terminal('unmapped');const out=e.seal();e.sample({route:'other-path'});e.terminal('cancelled');assert.deepEqual(e.seal(),out);assert.equal(out.entryDiagnostic?.reason,'rows-empty');assert.equal(out.entrySamples.length,16);assert.equal(out.entrySamplesTruncated,true);assert.ok(validEntryEvidence(out));
 assert.equal(validEntryEvidence({...out,entrySamples:[...out.entrySamples,out.entrySamples[0]!]}),false);assert.equal(validEntryEvidence({...out,entryDiagnostic:{...out.entryDiagnostic!,loadingFailures:11}}),false);assert.equal(validEntryEvidence({...out,entrySamples:[{...out.entrySamples[0]!,extra:secret}]}),false);
});

test('post-read missing/unsafe tab metadata and malformed top-level evidence remain classified terminal',async()=>{
 for(const [after,reason] of [[{status:'complete'},'url-missing'],[{url:secret,status:'complete'},'url-invalid'],[{url:href},'status-missing'],[{url:href,status:secret},'status-unrecognized'],[{url:href,pendingUrl:'https://other.example/'+secret},'pending-url-rejected']] as const){const f=fixture(),e=createEntryEvidence(Date.now());f.api.tabs.get=async()=>after;await assert.rejects(readIhgProbeDocument(f.api,2,href,async p=>p,e));assert.equal(e.seal().entryDiagnostic?.reason,reason);assert.equal(JSON.stringify(e.seal()).includes(secret),false);}
 for(const rows of [null,{},'raw-'+secret,[null],[{result:'ready',documentId:42}]]){const f=fixture(),e=createEntryEvidence(Date.now());f.api.scripting.executeScript=async()=>rows as never;await assert.rejects(readIhgProbeDocument(f.api,2,href,async p=>p,e));assert.ok(['row-malformed','document-id-missing'].includes(e.seal().entryDiagnostic?.reason??''));}
 const f=fixture(),e=createEntryEvidence(Date.now());f.api.tabs.get=async()=>{throw Error(secret);};await assert.rejects(readIhgProbeDocument(f.api,2,href,async p=>p,e));assert.equal(e.seal().entryDiagnostic?.reason,'tab-read-failed');
});
test('document cap and cancelled initialization keep finite diagnostic evidence',async()=>{
 const f=fixture();let documents=0;f.api.scripting.executeScript=async()=>[{result:'ready',documentId:secret+ ++documents}] as never;const out=await performIhgNativeProbe(request,f.api,new AbortController().signal);assert.equal(out.entryDiagnostic?.reason,'document-limit');assert.equal(documents,5);assert.equal(out.observedDocumentChanges,3);assert.equal(JSON.stringify(out).includes(secret),false);
 const g=fixture(),controller=new AbortController();controller.abort();const cancelled=await performIhgNativeProbe(request,g.api,controller.signal);assert.equal(cancelled.outcome,'cancelled');assert.equal(cancelled.entryDiagnostic?.reason,'cancelled');assert.equal(g.calls(),0);
});
test('late injected completion cannot alter sealed evidence',async()=>{
 const f=fixture(),e=createEntryEvidence(Date.now());let resolve!:(v:never)=>void;f.api.scripting.executeScript=()=>new Promise(r=>{resolve=r;});const pending=readIhgProbeDocument(f.api,2,href,async p=>p,e);e.terminal('deadline');const frozen=e.seal();resolve([{result:'ready',documentId:secret}] as never);await pending;assert.deepEqual(e.seal(),frozen);assert.equal(frozen.entrySamples.length,0);
});
