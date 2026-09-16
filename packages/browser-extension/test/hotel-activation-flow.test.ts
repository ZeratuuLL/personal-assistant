import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {performHotelDiscovery} from '../src/hotel/discovery-flow.js';
import {discoveryAction,discoveryMatchesRequest,type HotelDiscoveryRequest} from '../src/hotel/discovery-protocol.js';
import {hotelEntryDocument,hotelHyattVisibility,HotelTabs,type HotelBrowserApi,type HotelTab} from '../src/hotel/tabs.js';
import {hotelDiscoveryPage,type HotelEntryEvidence,type HotelEntryPageResult} from '../src/hotel/discovery-page.js';

const request:HotelDiscoveryRequest={source:'hyatt',profile:'synthetic',action:discoveryAction,step:'entry-activation-check'};
const evidence=(search=true):HotelEntryEvidence=>({readyState:'complete',controls:[{tag:'input',type:'text',name:search?'destination':null,id:null,role:null,testId:null,label:search?'Destination':'Explore',relevance:search?'search':'unknown'}],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]},layout:{totalElements:20,nativeControls:4,visibleNativeControls:2,authExcludedControls:0,openShadowHosts:1,frames:0}});
function fixture(){
 const tabs=new Map<number,HotelTab>([[1,{id:1,windowId:1,active:true,url:'https://unrelated.example/'}],[9,{id:9,windowId:2,active:true,url:'https://another.example/'}]]);
 const created=new Set<(tab:HotelTab)=>void>(),updates:{id:number;options:{url?:string;active?:true}}[]=[],injections:Parameters<HotelBrowserApi['scripting']['executeScript']>[0][]=[],events:string[]=[];
 let reads=0;
 const hooks={allowed:true,documentId:'doc-a',hiddenAfter:false,read:(active:boolean):HotelEntryPageResult=>({state:'ready',evidence:evidence(active)}),afterRead:(_active:boolean)=>{},updateActive:async(_id:number,apply:()=>HotelTab)=>apply(),query:async()=>[...tabs.values()].map(tab=>({...tab})),remove:async(id:number)=>{tabs.delete(id);}};
 const api:HotelBrowserApi={
  permissions:{contains:async()=>hooks.allowed},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>{throw Error('Must never focus a window');}},
  tabs:{onCreated:{addListener:fn=>{created.add(fn);},removeListener:fn=>{created.delete(fn);}},
   create:async options=>{assert.equal(options.active,false);const tab={id:2,...options};tabs.set(2,tab);for(const fn of created)fn(tab);return {...tab};},
   update:async(id,options)=>{updates.push({id,options});const apply=()=>{const tab=tabs.get(id);if(!tab)throw Error('Closed');if(options.active){for(const other of tabs.values())if(other.windowId===tab.windowId)other.active=false;events.push('selected:'+id);}Object.assign(tab,options);return {...tab};};if(options.active){events.push('requested:'+id);return hooks.updateActive(id,apply);}return apply();},
   get:async id=>{const tab=tabs.get(id);if(!tab)throw Error('Closed');return {...tab};},query:()=>hooks.query(),remove:async id=>{events.push('removed:'+id);await hooks.remove(id);}},
  scripting:{executeScript:async options=>{
   injections.push(options);assert.equal(options.world,'ISOLATED');assert.equal(options.target.tabId,2);
   const documentId=hooks.documentId,active=tabs.get(2)?.active===true;
   if(options.func===hotelEntryDocument)return [{documentId,result:'ready' as any}];
   if(options.func===hotelHyattVisibility)return [{documentId,result:(options.args[0]!==tabs.get(2)?.url?'untrusted':active&&!hooks.hiddenAfter?'visible':'hidden') as any}];
   assert.equal(options.func,hotelDiscoveryPage);assert.deepEqual(options.args,['hyatt']);assert.ok(options.target.documentIds);reads++;
   const result=hooks.read(active);hooks.afterRead(active);return [{documentId,result:result as any}];
  }},runtime:{id:'synthetic',getURL:name=>'chrome-extension://synthetic/'+name,onMessage:{addListener:()=>{},removeListener:()=>{}}},
 };
 return {api,tabs,hooks,updates,injections,events,created,reads:()=>reads,activeUpdates:()=>updates.filter(update=>update.options.active),run:(signal=new AbortController().signal)=>performHotelDiscovery(request,api,signal)};
}
function clock(t:TestContext){t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});}
async function drive<T>(t:TestContext,promise:Promise<T>):Promise<T>{
 let done=false;void promise.then(()=>{done=true;},()=>{done=true;});
 for(let i=0;i<260&&!done;i++){await new Promise(resolve=>setImmediate(resolve));if(!done)t.mock.timers.tick(250);}
 assert.ok(done,'operation must complete within its finite operation and cleanup budgets');return promise;
}
function preserved(f:ReturnType<typeof fixture>){assert.deepEqual([...f.tabs.keys()],[1,9]);assert.equal(f.created.size,0);}

test('Hyatt comparison waits for inactive controls, activates once, restores same-window tab and preserves other windows',async t=>{
 clock(t);const f=fixture();const {result,cleanupComplete}=await drive(t,f.run());
 assert.equal(result.outcome,'ready');assert.equal(cleanupComplete,true);assert.ok(discoveryMatchesRequest(result,request));
 assert.deepEqual(result.comparison,{before:{visibility:'hidden',searchControls:0,unknownControls:1,layout:evidence().layout},afterVisibility:'visible',restoration:'restored'});
 assert.equal(result.evidence?.controls[0]?.relevance,'search');assert.ok(f.reads()>2);
 assert.deepEqual(f.updates,[{id:2,options:{url:'https://www.hyatt.com/'}},{id:2,options:{active:true}},{id:1,options:{active:true}}]);
 assert.ok(f.injections.filter(call=>call.func!==hotelEntryDocument).every(call=>call.target.documentIds?.[0]==='doc-a'));
 assert.equal(f.tabs.get(1)?.active,true);assert.equal(f.tabs.get(9)?.active,true);preserved(f);
});
test('an activation with hidden visibility remains a reported comparison',async t=>{
 clock(t);const f=fixture();f.hooks.hiddenAfter=true;f.hooks.read=()=>({state:'ready',evidence:evidence()});
 const {result}=await drive(t,f.run());assert.equal(result.comparison?.afterVisibility,'hidden');assert.equal(result.outcome,'ready');preserved(f);
});
test('empty samples keep the after layout and finite unrecognized comparison',async t=>{
 clock(t);const f=fixture();f.hooks.read=()=>({state:'ready',evidence:{...evidence(),controls:[]}});
 const {result}=await drive(t,f.run());assert.equal(result.outcome,'entry-unrecognized');assert.equal(result.phase,'inspection');assert.equal(result.comparison?.before.searchControls,0);assert.equal(result.evidence?.layout?.totalElements,20);assert.ok(discoveryMatchesRequest(result,request));preserved(f);
});
test('ordinary Hyatt entry remains inactive and omits the comparison key',async t=>{
 clock(t);const f=fixture();f.hooks.read=()=>({state:'ready',evidence:evidence()});
 const {result}=await drive(t,performHotelDiscovery({...request,step:'entry'},f.api,new AbortController().signal));
 assert.equal(result.outcome,'ready');assert.equal(Object.hasOwn(result,'comparison'),false);assert.deepEqual(f.activeUpdates(),[]);assert.equal(f.injections.some(call=>call.func===hotelHyattVisibility),false);preserved(f);
});
test('missing, ambiguous, owned or moved active-tab snapshots prevent activation',async t=>{
 clock(t);
 for(const scenario of ['missing','ambiguous','owned','moved'] as const){
  const f=fixture();f.hooks.read=()=>({state:'ready',evidence:evidence()});
  if(scenario==='missing')f.tabs.get(1)!.active=false;
  if(scenario==='ambiguous')f.tabs.set(3,{id:3,windowId:1,active:true});
  f.hooks.afterRead=()=>{if(scenario==='owned'){f.tabs.get(2)!.active=true;f.tabs.get(1)!.active=false;}if(scenario==='moved')f.tabs.get(2)!.windowId=2;};
  const {result,cleanupComplete}=await drive(t,f.run());assert.equal(result.outcome,'activation-unavailable',scenario);assert.equal(result.phase,'activation');assert.equal(result.evidence,null);assert.equal(result.comparison,null);assert.equal(cleanupComplete,true);assert.deepEqual(f.activeUpdates(),[]);assert.equal(f.tabs.has(2),false);
 }
});
test('refusal, challenge and malformed before evidence never activate',async t=>{
 clock(t);
 for(const state of ['access-denied','challenge','rate-limited','site-changed','invalid'] as const){
  const f=fixture();f.hooks.read=()=>state==='invalid'?{state:'ready',evidence:{...evidence(),layout:undefined}}:{state,evidence:null};
  const {result}=await drive(t,f.run());assert.equal(result.outcome,state==='invalid'?'site-changed':state);assert.equal(result.evidence,null);assert.equal(result.comparison,null);assert.deepEqual(f.activeUpdates(),[]);preserved(f);
 }
});
test('after refusal discards the before sample and still restores',async t=>{
 clock(t);const f=fixture();f.hooks.read=active=>active?{state:'challenge',evidence:null}:{state:'ready',evidence:evidence()};
 const {result,cleanupComplete}=await drive(t,f.run());assert.equal(result.outcome,'challenge');assert.equal(result.evidence,null);assert.equal(result.comparison,null);assert.equal(cleanupComplete,true);assert.deepEqual(f.activeUpdates().map(update=>update.id),[2,1]);preserved(f);
});
test('user tab switches and window moves suppress restoration without closing unrelated tabs',async t=>{
 clock(t);
 for(const scenario of ['user-switch','owned-moved','prior-moved','prior-closed'] as const){
  const f=fixture();f.hooks.read=()=>({state:'ready',evidence:evidence()});
  f.hooks.afterRead=active=>{if(!active)return;if(scenario==='user-switch'){f.tabs.get(2)!.active=false;f.tabs.get(1)!.active=true;}if(scenario==='owned-moved')f.tabs.get(2)!.windowId=2;if(scenario==='prior-moved')f.tabs.get(1)!.windowId=2;if(scenario==='prior-closed')f.tabs.delete(1);};
  const {result,cleanupComplete}=await drive(t,f.run());assert.equal(result.outcome,'ready');assert.equal(cleanupComplete,true);assert.equal(result.comparison?.restoration,scenario.startsWith('prior-')?'prior-tab-unavailable':'user-switched');assert.deepEqual(f.activeUpdates().map(update=>update.id),[2]);assert.equal(f.tabs.has(2),false);assert.equal(f.tabs.has(9),true);
 }
});
test('same-URL document replacement, full-query changes and fragment changes reject active evidence',async t=>{
 clock(t);
 for(const scenario of ['document','query','fragment'] as const){
  const f=fixture();f.hooks.read=()=>({state:'ready',evidence:evidence()});f.hooks.afterRead=active=>{if(!active)return;if(scenario==='document')f.hooks.documentId='doc-b';else f.tabs.get(2)!.url+=scenario==='query'?'?state=changed':'#changed';};
  const {result,cleanupComplete}=await drive(t,f.run());assert.equal(result.outcome,'site-changed',scenario);assert.equal(result.evidence,null);assert.equal(result.comparison,null);assert.equal(cleanupComplete,true);assert.deepEqual(f.activeUpdates().map(update=>update.id),[2,1]);preserved(f);
 }
});
test('the chosen full query and fragment href remains pinned in every visibility read',async t=>{
 clock(t);const f=fixture();f.hooks.read=()=>({state:'ready',evidence:evidence()});
 const update=f.api.tabs.update;f.api.tabs.update=async(id,options)=>{const tab=await update(id,options);if(options.url){f.tabs.get(id)!.url+='?locale=en#booking';return {...f.tabs.get(id)!};}return tab;};
 const {result}=await drive(t,f.run());assert.equal(result.outcome,'ready');assert.ok(f.injections.filter(call=>call.func===hotelHyattVisibility).every(call=>call.args[0]==='https://www.hyatt.com/?locale=en#booking'));preserved(f);
});
test('cancelled active inspection restores independently of the operation signal',async t=>{
 clock(t);const f=fixture(),controller=new AbortController();f.hooks.read=()=>({state:'ready',evidence:evidence()});f.hooks.afterRead=active=>{if(active)controller.abort();};
 const {result,cleanupComplete}=await drive(t,f.run(controller.signal));assert.equal(result.outcome,'cancelled');assert.equal(result.comparison,null);assert.equal(cleanupComplete,true);assert.deepEqual(f.activeUpdates().map(update=>update.id),[2,1]);preserved(f);
});
test('activation rejection after a side effect still restores the previous tab',async t=>{
 clock(t);const f=fixture();f.hooks.read=()=>({state:'ready',evidence:evidence()});f.hooks.updateActive=async(id,apply)=>{const tab=apply();if(id===2)throw Error('Rejected after side effect');return tab;};
 const {result,cleanupComplete}=await drive(t,f.run());assert.equal(result.outcome,'network-error');assert.equal(result.evidence,null);assert.equal(result.comparison,null);assert.equal(cleanupComplete,true);assert.deepEqual(f.events.filter(event=>event.startsWith('selected:')),['selected:2','selected:1']);preserved(f);
});
test('late activation settles before restoration even after the operation wait times out',async t=>{
 clock(t);const f=fixture();f.hooks.read=()=>({state:'ready',evidence:evidence()});f.hooks.updateActive=(id,apply)=>id===2?new Promise(resolve=>setTimeout(()=>resolve(apply()),7000)):Promise.resolve(apply());
 const {result,cleanupComplete}=await drive(t,f.run());assert.equal(result.outcome,'timeout');assert.equal(cleanupComplete,true);assert.deepEqual(f.events.filter(event=>event.startsWith('selected:')),['selected:2','selected:1']);assert.ok(f.events.indexOf('selected:2')<f.events.indexOf('requested:1'));preserved(f);
});
test('cancellation waits for the actual activation settlement before restoring',async t=>{
 clock(t);const f=fixture(),controller=new AbortController();f.hooks.read=()=>({state:'ready',evidence:evidence()});
 f.hooks.updateActive=(id,apply)=>id===2?new Promise(resolve=>{setTimeout(()=>controller.abort(),500);setTimeout(()=>resolve(apply()),2000);}):Promise.resolve(apply());
 const {result,cleanupComplete}=await drive(t,f.run(controller.signal));assert.equal(result.outcome,'cancelled');assert.equal(cleanupComplete,true);assert.ok(f.events.indexOf('selected:2')<f.events.indexOf('requested:1'));preserved(f);
});
test('unresolved activation skips restoration but still removes owned tabs within the cleanup budget',async t=>{
 clock(t);const f=fixture();f.hooks.read=()=>({state:'ready',evidence:evidence()});f.hooks.updateActive=id=>{assert.equal(id,2);return new Promise(()=>{});};
 const {result,cleanupComplete}=await drive(t,f.run());assert.equal(result.outcome,'cleanup-failed');assert.equal(result.phase,'cleanup');assert.equal(result.evidence,null);assert.equal(result.comparison,null);assert.equal(cleanupComplete,false);assert.deepEqual(f.activeUpdates().map(update=>update.id),[2]);assert.ok(Date.now()<=11000);preserved(f);
});
test('restoration rejection or a hung raw update cannot claim a completed comparison',async t=>{
 clock(t);
 for(const hang of [false,true]){
  const f=fixture();f.hooks.read=()=>({state:'ready',evidence:evidence()});f.hooks.updateActive=(id,apply)=>id===2?Promise.resolve(apply()):hang?new Promise(()=>{}):Promise.reject(Error('Restore failed'));
  const {result,cleanupComplete}=await drive(t,f.run());assert.equal(result.outcome,'cleanup-failed');assert.equal(result.evidence,null);assert.equal(result.comparison,null);assert.equal(cleanupComplete,false);assert.deepEqual(f.activeUpdates().map(update=>update.id),[2,1]);preserved(f);
 }
});
test('restoration waits for its actual fulfillment before removing the owned tab',async t=>{
 clock(t);const f=fixture();f.hooks.read=()=>({state:'ready',evidence:evidence()});f.hooks.updateActive=(id,apply)=>id===1?new Promise(resolve=>setTimeout(()=>resolve(apply()),2500)):Promise.resolve(apply());
 const {result,cleanupComplete}=await drive(t,f.run());assert.equal(result.outcome,'ready');assert.equal(cleanupComplete,true);assert.ok(f.events.indexOf('selected:1')<f.events.indexOf('removed:2'));preserved(f);
});
test('cleanup discovers owned descendants and reports failed removals without evidence',async t=>{
 clock(t);
 for(const fail of [false,true]){
  const f=fixture();f.hooks.read=()=>({state:'ready',evidence:evidence()});f.hooks.afterRead=active=>{if(active){f.tabs.set(3,{id:3,openerTabId:2,windowId:1,active:false});f.tabs.set(4,{id:4,openerTabId:3,windowId:1,active:false});f.tabs.set(5,{id:5,openerTabId:1,windowId:1,active:false});}};
  if(fail)f.hooks.remove=async()=>{throw Error('Cannot remove');};
  const {result,cleanupComplete}=await drive(t,f.run());assert.equal(cleanupComplete,!fail);assert.equal(result.outcome,fail?'cleanup-failed':'ready');if(fail){assert.equal(result.evidence,null);assert.equal(result.comparison,null);}else{assert.deepEqual([...f.tabs.keys()],[1,9,5]);assert.equal(f.created.size,0);}
 }
});
test('new Hyatt tab operations reject Marriott and unowned ids before any activation',async t=>{
 clock(t);const f=fixture();const marriott=new HotelTabs(f.api,new AbortController().signal,'marriott');
 await assert.rejects(marriott.readHyattActivationSample(1),{reason:'site-changed'});await assert.rejects(marriott.activateHyattComparison(1,{href:'https://www.hyatt.com/',documentId:'doc-a'}),{reason:'site-changed'});
 assert.deepEqual(f.activeUpdates(),[]);assert.equal(await drive(t,marriott.close()),true);
});
test('activation settlement after failed cleanup cannot schedule a deferred restoration',async t=>{
 clock(t);const f=fixture();let release:(tab:HotelTab)=>void=()=>{};
 f.hooks.read=()=>({state:'ready',evidence:evidence()});f.hooks.updateActive=()=>new Promise(resolve=>{release=resolve;});
 const {result,cleanupComplete}=await drive(t,f.run());assert.equal(result.outcome,'cleanup-failed');assert.equal(cleanupComplete,false);preserved(f);
 release({id:2,windowId:1,active:true});await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(10000);await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(f.activeUpdates().map(update=>update.id),[2]);assert.equal(result.comparison,null);
});
test('a late restoration fulfillment leaves the returned cleanup failure unchanged and cannot retry',async t=>{
 clock(t);const f=fixture();let release:()=>void=()=>{};
 f.hooks.read=()=>({state:'ready',evidence:evidence()});f.hooks.updateActive=(id,apply)=>id===2?Promise.resolve(apply()):new Promise(resolve=>{release=()=>resolve(apply());});
 const {result,cleanupComplete}=await drive(t,f.run());assert.equal(result.outcome,'cleanup-failed');assert.equal(cleanupComplete,false);preserved(f);
 release();await new Promise(resolve=>setImmediate(resolve));assert.equal(result.outcome,'cleanup-failed');assert.equal(result.comparison,null);assert.deepEqual(f.activeUpdates().map(update=>update.id),[2,1]);
});
