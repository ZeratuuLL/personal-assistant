import test from 'node:test';
import assert from 'node:assert/strict';
import {performHotelDiscovery,emptyDiscovery} from '../src/hotel/discovery-flow.js';
import {performHotelExistingEntry} from '../src/hotel/existing-entry-flow.js';
import {discoveryAction,discoveryMatchesRequest,type HotelDiscoveryRequest} from '../src/hotel/discovery-protocol.js';
import {hotelDiscoveryPage,type HotelEntryEvidence} from '../src/hotel/discovery-page.js';
import {hotelEntryDocument,type HotelBrowserApi,type HotelTab} from '../src/hotel/tabs.js';
for(const source of ['marriott','hyatt'] as const){
 const origin='https://www.'+source+'.com';
const request:HotelDiscoveryRequest={source,profile:'synthetic',action:discoveryAction,step:'existing-entry',tabId:37};
const evidence=():HotelEntryEvidence=>({readyState:'complete',controls:[{tag:'input',type:'text',name:'destination',id:null,role:null,testId:null,label:'Destination',relevance:'search'},...(source==='hyatt'?[{tag:'element' as const,type:null,name:null,id:null,role:'searchbox',testId:null,label:'Find hotels',relevance:'search' as const}]:[])],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]},...(source==='hyatt'?{publicFrames:[{kind:'hyatt-src',path:'/booking',id:null,title:'Hotel search',visible:true}],diagnostics:{omittedControls:{hidden:0,privateType:0,authContext:0,labelExcluded:0},customHosts:[{tag:'hotel-search',openShadow:true,nativeControls:1,genericControls:1}],frames:[]}}:{})});
const layout={totalElements:12,nativeControls:0,visibleNativeControls:0,authExcludedControls:0,openShadowHosts:0,frames:0};
const never=()=>new Promise<never>(()=>{});
function fixture(){
 const calls:string[]=[],forbidden:string[]=[],targets:unknown[]=[];
 const fail=(name:string)=>()=>{forbidden.push(name);throw Error(name+' forbidden');};
 const hooks:{allowed:()=>Promise<boolean>;get:(count:number)=>Promise<HotelTab>;script:(count:number,collector:boolean)=>Promise<any>}={
  allowed:async()=>true,
  get:async()=>({id:37,url:origin+'/observed?opaque=in-memory#only',status:'complete'}),
  script:async(_count,collector)=>[{documentId:'original-doc',result:collector?{state:'ready',evidence:evidence()}:'ready'}],
 };let gets=0,scripts=0;
 const api:HotelBrowserApi={permissions:{contains:async opts=>{calls.push('permission');assert.deepEqual(opts,{permissions:['scripting'],origins:[origin+'/*']});return hooks.allowed();}},
  windows:{getAll:fail('windows.getAll'),update:fail('windows.update')},
  tabs:{onCreated:{addListener:fail('tabs.onCreated.add'),removeListener:fail('tabs.onCreated.remove')},create:fail('tabs.create'),update:fail('tabs.update'),remove:fail('tabs.remove'),query:fail('tabs.query'),get:async id=>{calls.push('get');assert.equal(id,37);return hooks.get(++gets);}},
  runtime:{id:'synthetic',getURL:fail('runtime.getURL'),onMessage:{addListener:fail('runtime.onMessage.add'),removeListener:fail('runtime.onMessage.remove')}},
  scripting:{executeScript:async opts=>{const collector=opts.func===hotelDiscoveryPage;calls.push(collector?'collector':'pin');assert.ok(collector||opts.func===hotelEntryDocument);assert.equal(opts.world,'ISOLATED');assert.equal(opts.injectImmediately,true);assert.deepEqual(opts.args,[source]);targets.push(opts.target);return hooks.script(++scripts,collector);}},
 };
 const run=async(signal=new AbortController().signal)=>{const response=await performHotelDiscovery(request,api,signal);assert.equal(response.cleanupComplete,true);assert.equal(response.result.inspection,'existing-tab');assert.ok(discoveryMatchesRequest(response.result,request));assert.deepEqual(forbidden,[]);assert.ok(calls.filter(x=>x==='collector').length<=1);const serialized=JSON.stringify(response);assert.ok(!serialized.includes('opaque'));assert.ok(!serialized.includes('original-doc'));assert.ok(!serialized.includes('tabId'));return response.result;};
 return {api,hooks,calls,forbidden,targets,run};
}
test(source+': existing dispatch reads only explicit tab, original document and one collector',async()=>{
 const f=fixture(),result=await f.run();assert.equal(result.outcome,'ready');assert.equal(result.phase,'completed');assert.deepEqual(result.evidence,evidence());
 assert.deepEqual(f.calls,['permission','get','pin','get','collector','pin','get']);
 assert.deepEqual(f.targets,[{tabId:37},{tabId:37,documentIds:['original-doc']},{tabId:37,documentIds:['original-doc']}]);
});
test(source+': all existing failures keep provenance, and permission rejection precedes tab access',async()=>{
 assert.equal(emptyDiscovery(request,'network-error').inspection,'existing-tab');
 const f=fixture();f.hooks.allowed=async()=>false;const result=await f.run();assert.equal(result.outcome,'permission-required');assert.equal(result.phase,'initialization');assert.equal(result.evidence,null);assert.deepEqual(f.calls,['permission']);
});
test(source+': pre-abort and invalid modes touch no browser APIs',async()=>{
 const f=fixture(),controller=new AbortController();controller.abort();const result=await f.run(controller.signal);assert.equal(result.outcome,'cancelled');assert.deepEqual(f.calls,[]);
 for(const bad of [{...request,source:'hilton'},{...request,tabId:0},{...request,tabId:2147483648},{...request,tabId:undefined}])await assert.rejects(performHotelExistingEntry(bad as HotelDiscoveryRequest,f.api,new AbortController().signal));
 assert.deepEqual(f.calls,[]);
});
test(source+': missing, pending, loading, wrong origin, malformed URL, userinfo and returned-id mismatch fail without collector',async()=>{
 const badTabs:unknown[]=[undefined,null,{}, {id:38,url:'https://www.'+source+'.com/'},{id:37},
  {id:37,url:'https://www.'+source+'.com/',pendingUrl:'https://www.'+source+'.com/next'}, {id:37,url:'https://www.'+source+'.com/',status:'loading'},
  ...['about:blank','invalid','http://www.'+source+'.com/','https://'+source+'.com/','https://www.'+(source==='hyatt'?'marriott':'hyatt')+'.com/','https://user:secret@www.'+source+'.com/','https://www.'+source+'.com.evil.example/','https://www.'+source+'.com:444/'].map(url=>({id:37,url}))];
 for(const tab of badTabs){const f=fixture();f.hooks.get=async()=>tab as HotelTab;const r=await f.run();assert.equal(r.outcome,'site-changed');assert.equal(r.evidence,null);assert.deepEqual(f.calls,['permission','get']);}
});
test(source+': each href guard rejects full URL changes, pending navigation, missing tabs and mismatched ids',async()=>{
 for(const guard of [2,3])for(const changed of [{id:37,url:'https://www.'+source+'.com/changed'}, {id:37,url:'https://www.'+source+'.com/observed?opaque=changed#only'}, {id:37,url:'https://www.'+source+'.com/observed?opaque=in-memory#changed'}, {id:37,url:'https://www.'+source+'.com/',pendingUrl:'https://www.'+source+'.com/next'}, {id:38,url:'https://www.'+source+'.com/'},undefined]){
  const f=fixture(),get=f.hooks.get;f.hooks.get=async n=>n===guard?changed as HotelTab:get(n);const result=await f.run();assert.equal(result.outcome,'site-changed');assert.equal(result.evidence,null);assert.equal(f.calls.filter(x=>x==='collector').length,guard===2?0:1);
 }
});
test(source+': initial pins must identify one ready original document',async()=>{
 for(const pins of [null,undefined,[],[{}],[{documentId:'',result:'ready'}],[{documentId:1,result:'ready'}],[{documentId:'original-doc',result:'loading'}],[{documentId:'original-doc',result:'untrusted'}],[{documentId:'original-doc',result:'ready'},{documentId:'other',result:'ready'}]]){
  const f=fixture();f.hooks.script=async()=>pins;const result=await f.run();assert.equal(result.outcome,'site-changed');assert.equal(result.evidence,null);assert.equal(f.calls.includes('collector'),false);
 }
});
test(source+': post-read document guards discard evidence on same-href reload, loading or multiple frames',async()=>{
 for(const pins of [null,undefined,[],[{documentId:'replacement-doc',result:'ready'}],[{documentId:'original-doc',result:'loading'}],[{documentId:'original-doc',result:'untrusted'}],[{documentId:'original-doc',result:'ready'},{documentId:'other',result:'ready'}]]){
  const f=fixture(),script=f.hooks.script;f.hooks.script=async(n,c)=>n===3?pins:script(n,c);const result=await f.run();assert.equal(result.outcome,'site-changed');assert.equal(result.evidence,null);assert.equal(f.calls.filter(x=>x==='collector').length,1);
 }
});
test(source+': refusals and pending collector results are finite, with no retry or retained metadata',async()=>{
 for(const state of ['access-denied','challenge','rate-limited','site-changed','pending']){
  const f=fixture(),script=f.hooks.script;f.hooks.script=async(n,c)=>c?[{documentId:'original-doc',result:{state,evidence:null}}]:script(n,c);const r=await f.run();assert.equal(r.outcome,state==='pending'?'site-changed':state);assert.equal(r.evidence,null);assert.equal(r.phase,'inspection');assert.equal(f.calls.filter(x=>x==='collector').length,1);
 }
});
test(source+': metadata shell and public prose retain existing unrecognized semantics without waiting',async()=>{
 for(const withLayout of [false,true]){
  const f=fixture(),script=f.hooks.script,shell={...evidence(),controls:[],...(source==='marriott'?{pageText:[{kind:'heading',text:'Find your next stay'}]}:{}),...(withLayout?{layout}:{})};
  f.hooks.script=async(n,c)=>c?[{documentId:'original-doc',result:{state:'ready',evidence:shell}}]:script(n,c);const result=await f.run();assert.equal(result.outcome,'entry-unrecognized');assert.equal(result.phase,'inspection');assert.deepEqual(result.evidence,withLayout?shell:null);assert.equal(f.calls.filter(x=>x==='collector').length,1);
 }
});
test(source+': malformed collector results, private additions and wrong document ids discard all evidence',async()=>{
 const payloads:unknown[]=[undefined,{}, {state:'ready',evidence:null},{state:'ready',evidence:{...evidence(),rawHTML:'private'}},{state:'ready',evidence:{...evidence(),controls:[{...evidence().controls[0],value:'private'}]}},{state:'ready',evidence:{...evidence(),pageText:[{kind:'leaf',text:'My account'}]}},{state:'access-denied',evidence:evidence()},{state:'ready',evidence:evidence(),extra:'private'}];
 for(const payload of payloads){const f=fixture(),script=f.hooks.script;f.hooks.script=async(n,c)=>c?[{documentId:'original-doc',result:payload}]:script(n,c);const r=await f.run();assert.equal(r.outcome,'site-changed');assert.equal(r.evidence,null);}
 for(const sample of [null,undefined,[],[{documentId:'replacement-doc',result:{state:'ready',evidence:evidence()}}],[{documentId:'original-doc',result:{state:'ready',evidence:evidence()}},{documentId:'other',result:{state:'ready',evidence:evidence()}}]]){
  const f=fixture(),script=f.hooks.script;f.hooks.script=async(n,c)=>c?sample:script(n,c);const r=await f.run();assert.equal(r.outcome,'site-changed');assert.equal(r.evidence,null);
 }
});
test(source+': collector evidence above 23 KiB is discarded even if within protocol evidence bound',async()=>{
 const crowded={...evidence(),controls:Array.from({length:24},()=>({...evidence().controls[0]!,type:'x'.repeat(128),name:'x'.repeat(128),id:'x'.repeat(128),role:'x'.repeat(128),testId:'x'.repeat(128),label:'x'.repeat(128)}))};
 while(new TextEncoder().encode(JSON.stringify(crowded)).byteLength<=23*1024)crowded.controls.push({...crowded.controls[0]!});
 assert.ok(new TextEncoder().encode(JSON.stringify(crowded)).byteLength<24*1024);
 const f=fixture(),script=f.hooks.script;f.hooks.script=async(n,c)=>c?[{documentId:'original-doc',result:{state:'ready',evidence:crowded}}]:script(n,c);const r=await f.run();assert.equal(r.outcome,'site-changed');assert.equal(r.evidence,null);
});
test(source+': generic errors at every read stage are finite network failures',async()=>{
 for(const stage of ['permission','get-1','get-2','get-3','script-1','script-2','script-3']){
  const f=fixture(),get=f.hooks.get,script=f.hooks.script;f.hooks.allowed=async()=>{if(stage==='permission')throw Error('private API failure');return true;};
  f.hooks.get=async n=>{if(stage==='get-'+n)throw Error('private API failure');return get(n);};f.hooks.script=async(n,c)=>{if(stage==='script-'+n)throw Error('private API failure');return script(n,c);};
  const r=await f.run();assert.equal(r.outcome,'network-error');assert.equal(r.evidence,null);assert.ok(!JSON.stringify(r).includes('private API failure'));
 }
});
test(source+': abort at every read boundary prevents following calls and drops evidence',async()=>{
 for(const stage of ['permission','get-1','get-2','get-3','script-1','script-2','script-3']){
  const f=fixture(),controller=new AbortController(),get=f.hooks.get,script=f.hooks.script;
  f.hooks.allowed=async()=>{if(stage==='permission')controller.abort();return true;};
  f.hooks.get=async n=>{if(stage==='get-'+n)controller.abort();return get(n);};f.hooks.script=async(n,c)=>{if(stage==='script-'+n)controller.abort();return script(n,c);};
  const r=await f.run(controller.signal);assert.equal(r.outcome,'cancelled');assert.equal(r.evidence,null);
 }
});
test(source+': overall deadline checked after every read and never revived by ready evidence',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);
 for(const stage of ['permission','get-1','get-2','get-3','script-1','script-2','script-3']){
  now=1000;const f=fixture(),get=f.hooks.get,script=f.hooks.script;f.hooks.allowed=async()=>{if(stage==='permission')now+=15000;return true;};
  f.hooks.get=async n=>{if(stage==='get-'+n)now+=15000;return get(n);};f.hooks.script=async(n,c)=>{if(stage==='script-'+n)now+=15000;return script(n,c);};
  const r=await f.run();assert.equal(r.outcome,'timeout');assert.equal(r.evidence,null);
 }
});
test(source+': hung permission, tab, document and collector reads obey individual limits',async t=>{
 for(const [stage,limit] of [['permission',2000],['get',2000],['document',2500],['collector',4000]] as const){
  t.mock.timers.enable({apis:['setTimeout']});const f=fixture(),script=f.hooks.script;
  if(stage==='permission')f.hooks.allowed=never;else if(stage==='get')f.hooks.get=never;else f.hooks.script=async(n,c)=>stage==='collector'?c?never():script(n,c):never();
  const pending=f.run();for(let i=0;i<100;i++)await Promise.resolve();let finished=false;pending.then(()=>{finished=true;});t.mock.timers.tick(limit-1);for(let i=0;i<100;i++)await Promise.resolve();assert.equal(finished,false,stage+' should still await its bounded read');t.mock.timers.tick(1);const r=await pending;assert.equal(r.outcome,'timeout');assert.equal(r.evidence,null);t.mock.timers.reset();
 }
});
test(source+': remaining overall time caps the collector below its individual maximum',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);t.mock.timers.enable({apis:['setTimeout']});const f=fixture(),script=f.hooks.script;
 f.hooks.script=async(n,c)=>{if(c)return never();if(n===1)now+=13000;return script(n,c);};
 const pending=f.run();for(let i=0;i<30;i++)await Promise.resolve();t.mock.timers.tick(1999);let finished=false;pending.then(()=>{finished=true;});for(let i=0;i<10;i++)await Promise.resolve();assert.equal(finished,false);t.mock.timers.tick(1);const r=await pending;assert.equal(r.outcome,'timeout');assert.equal(r.evidence,null);
});

test(source+': abort during a hung collector returns promptly without final guards or later reads',async()=>{
 const f=fixture(),controller=new AbortController(),script=f.hooks.script;let collectorStarted!:()=>void;const started=new Promise<void>(resolve=>{collectorStarted=resolve;});
 f.hooks.script=async(n,c)=>{if(c){collectorStarted();return never();}return script(n,c);};
 const pending=f.run(controller.signal);await started;controller.abort();const result=await pending;assert.equal(result.outcome,'cancelled');assert.equal(result.evidence,null);assert.deepEqual(f.calls,['permission','get','pin','get','collector']);
});

}
