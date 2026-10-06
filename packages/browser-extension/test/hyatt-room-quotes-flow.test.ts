import test from 'node:test';
import assert from 'node:assert/strict';
import {performHyattRoomQuotes} from '../src/hotel/hyatt-room-quotes-flow.js';
import {hyattRoomQuotesPage} from '../src/hotel/hyatt-room-quotes-page.js';
import {hyattRoomQuotesUrl,hyattRoomQuotesMatch,type HyattRoomQuotesRequest,type HyattRoomQuotesPage} from '../src/hotel/hyatt-room-quotes-protocol.js';
import {hyattNativeResultDocument} from '../src/hotel/hyatt-native-result-document.js';
import type {HotelBrowserApi,HotelTab} from '../src/hotel/tabs.js';
const request:HyattRoomQuotesRequest={source:'hyatt',profile:'synthetic',action:'search-hyatt-room-quotes-v1',query:{spiritCode:'abcde',checkIn:'2027-02-02',checkOut:'2027-02-05',adults:3,payments:['cash','points']}};
const page:HyattRoomQuotesPage={state:'unavailable',list:null,selectedRoom:null,quotes:[],coverage:{summariesSelected:0,summariesAttempted:0,summariesSucceeded:0,summariesFailed:0,truncated:false},unsupported:{multiroom:'identical-rooms-only',mixed:'untested'},eligibility:'unverified'};
function fixture(){
 const href=hyattRoomQuotesUrl(request.query),calls:string[]=[],owned=new Map<number,HotelTab>();let documentId='original',listener:((tab:HotelTab)=>void)|undefined;
 const hooks={permission:async()=>true,windows:async()=>[{id:3,type:'normal'}],get:async(id:number):Promise<HotelTab>=>({...owned.get(id)!}),pin:async():Promise<any[]>=>[{documentId,result:'ready'}],page:async():Promise<any[]>=>[{documentId,result:structuredClone(page)}],remove:async(id:number)=>{assert.notEqual(id,91);owned.delete(id);}};
 const api:HotelBrowserApi={permissions:{contains:async value=>{assert.deepEqual(value,{permissions:['scripting'],origins:['https://www.hyatt.com/*']});calls.push('permission');return hooks.permission();}},windows:{getAll:async()=>hooks.windows(),update:async()=>{throw Error('No focus');}},
 tabs:{onCreated:{addListener:fn=>{listener=fn;},removeListener:()=>{calls.push('unlisten');}},create:async value=>{assert.deepEqual(value,{windowId:3,url:'about:blank',active:false});calls.push('create');const tab={id:37,url:'about:blank'};owned.set(37,tab);return tab;},update:async(id,value)=>{assert.equal(id,37);assert.deepEqual(value,{url:href});calls.push('navigate');const tab={id,url:href,status:'complete'};owned.set(id,tab);return tab;},get:async id=>{assert.equal(id,37);calls.push('get');return hooks.get(id);},query:async()=>[{id:91,url:'https://example.invalid/user'},...owned.values()],remove:async id=>{calls.push('remove-'+id);return hooks.remove(id);}},
 scripting:{executeScript:async(options:any)=>{assert.equal(options.injectImmediately,true);assert.equal(options.target.tabId,37);if(options.func===hyattNativeResultDocument){assert.equal(options.world,'ISOLATED');assert.deepEqual(options.args,[href]);calls.push('pin');return hooks.pin() as any;}assert.equal(options.func,hyattRoomQuotesPage);assert.equal(options.world,'MAIN');assert.deepEqual(options.target.documentIds,['original']);assert.deepEqual(options.args.slice(0,2),['quotes',request.query]);assert.ok(options.args[2]>=4000&&options.args[2]<=32000);calls.push('capture');return hooks.page() as any;}},runtime:{id:'extension',getURL:()=>{throw Error('No UI');},onMessage:{addListener:()=>{},removeListener:()=>{}}}};
 return {api,hooks,calls,owned,replace:()=>{documentId='replaced';},changeURL:()=>{owned.set(37,{id:37,url:href+'&kids=1'});},child:()=>{const tab={id:38,openerTabId:37};owned.set(38,tab);listener?.(tab);},run:(signal=new AbortController().signal)=>performHyattRoomQuotes(request,api,signal)};
}
async function flush(){for(let i=0;i<180;i++)await Promise.resolve();}
async function drive(t:any,f:ReturnType<typeof fixture>,signal?:AbortSignal){let done=false;const pending=f.run(signal).finally(()=>{done=true;});for(let i=0;i<240&&!done;i++){await flush();if(!done)t.mock.timers.tick(250);}assert.ok(done,'flow bounded');const value=await pending;assert.ok(hyattRoomQuotesMatch(value.result,request),JSON.stringify(value));assert.equal(value.result.cleanupComplete,value.cleanupComplete);return value;}
test('room quote flow pins a single inactive owned tab and closes only it and descendants',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=fixture(),original=f.hooks.page;f.hooks.page=async()=>{f.child();return original();};const value=await drive(t,f);
 assert.equal(value.result.status,'unavailable');assert.deepEqual(value.result.page,page);assert.equal(value.cleanupComplete,true);assert.deepEqual(f.calls.filter(x=>x.startsWith('remove')).sort(),['remove-37','remove-38']);assert.equal(f.calls.filter(x=>x==='capture').length,1);assert.equal(f.calls.filter(x=>x==='pin').length,4);assert.equal(f.owned.size,0);
});
test('changed document, exact URL, malformed result and exceptions discard the page without another request',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const mode of ['document','url','malformed','throw']){const f=fixture(),original=f.hooks.page;f.hooks.page=async()=>{if(mode==='throw')throw Error('PRIVATE');const rows=await original();if(mode==='document')f.replace();if(mode==='url')f.changeURL();if(mode==='malformed')rows[0].result.extra=true;return rows;};const value=await drive(t,f);assert.equal(value.result.status,mode==='throw'?'network-error':'site-changed');assert.equal(value.result.page,null);assert.equal(value.cleanupComplete,true);assert.equal(f.calls.filter(x=>x==='capture').length,1);assert.doesNotMatch(JSON.stringify(value),/PRIVATE/);}
});
test('permission, no browser and pre-cancel do not create a tab',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const mode of ['permission','browser','cancel']){const f=fixture(),controller=new AbortController();if(mode==='permission')f.hooks.permission=async()=>false;if(mode==='browser')f.hooks.windows=async()=>[];if(mode==='cancel')controller.abort();const value=await drive(t,f,controller.signal);assert.equal(value.result.status,mode==='permission'?'permission-required':mode==='browser'?'browser-required':'cancelled');assert.equal(f.calls.includes('create'),false);assert.equal(value.cleanupComplete,true);}
});
test('bounded injection and cancellation clean up, with late results unable to mutate output',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const cancel of [false,true]){t.mock.timers.setTime(10000);const f=fixture(),controller=new AbortController();let resolve!:(value:any[])=>void;f.hooks.page=()=>new Promise(yes=>{resolve=yes;});const pending=f.run(controller.signal);await flush();t.mock.timers.tick(250);await flush();assert.ok(f.calls.includes('capture'));if(cancel)controller.abort();else t.mock.timers.tick(35000);await flush();const value=await pending;assert.equal(value.result.status,cancel?'cancelled':'timeout');assert.equal(value.result.page,null);assert.equal(value.cleanupComplete,true);const saved=JSON.stringify(value),count=f.calls.length;resolve([{documentId:'original',result:page}]);await flush();assert.equal(JSON.stringify(value),saved);assert.equal(f.calls.length,count);}
});
test('navigation settling is bounded and wrong route stops before injection',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const mode of ['pending','wrong']){const f=fixture();f.hooks.get=async id=>mode==='pending'?{id,pendingUrl:hyattRoomQuotesUrl(request.query)}:{id,url:'https://www.hyatt.com/'};const value=await drive(t,f);assert.equal(value.result.status,mode==='pending'?'timeout':'site-changed');assert.equal(f.calls.includes('capture'),false);assert.equal(value.cleanupComplete,true);}
});
test('cleanup failure and cancellation during cleanup clear previously captured pages',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const cancel of [false,true]){const f=fixture(),controller=new AbortController(),remove=f.hooks.remove;f.hooks.remove=async id=>{if(cancel){controller.abort();return remove(id);}throw Error('PRIVATE');};const value=await drive(t,f,controller.signal);assert.equal(value.result.status,cancel?'cancelled':'cleanup-failed');assert.equal(value.result.page,null);assert.equal(value.cleanupComplete,cancel);}
});
test('malformed query stops before browser API work',async()=>{
 const f=fixture();await assert.rejects(performHyattRoomQuotes({...request,query:{...request.query,adults:9}},f.api,new AbortController().signal),/site-changed/);assert.deepEqual(f.calls,[]);
});

test('slow preparation passes a reduced MAIN budget and late pins refuse another injection',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const f=fixture();let budget:number|undefined;
 f.hooks.permission=async()=>{t.mock.timers.setTime(Date.now()+4000);return true;};
 const create=f.api.tabs.create,update=f.api.tabs.update,execute=f.api.scripting.executeScript;
 f.api.tabs.create=async options=>{t.mock.timers.setTime(Date.now()+3000);return create(options);};
 f.api.tabs.update=async(id,options)=>{t.mock.timers.setTime(Date.now()+3000);return update(id,options);};
 f.api.scripting.executeScript=async options=>{if(options.func===hyattRoomQuotesPage)budget=options.args[2];return execute(options);};
 const value=await drive(t,f);assert.equal(value.result.status,'unavailable');assert.equal(value.cleanupComplete,true);assert.equal(budget,30750);
 t.mock.timers.setTime(10000);const late=fixture(),pin=late.hooks.pin;let count=0;late.hooks.pin=async()=>{if(++count===3)t.mock.timers.setTime(50000);return pin();};
 const stopped=await drive(t,late);assert.equal(stopped.result.status,'timeout');assert.equal(late.calls.includes('capture'),false);assert.equal(stopped.cleanupComplete,true);
});
