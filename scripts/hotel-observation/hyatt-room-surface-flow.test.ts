import test from 'node:test';
import assert from 'node:assert/strict';
import {performHyattRoomSurface} from './hyatt-room-surface-flow.js';
import {hyattRoomSurfaceQuery,hyattRoomSurfaceUrl,validHyattRoomSurfaceRequest,validHyattRoomSurfaceResult,type HyattRoomSurfaceRequest} from './hyatt-room-surface-protocol.js';
import {hyattRoomSeedPage} from '../../packages/browser-extension/src/hotel/hyatt-room-seed-page.js';
import {hyattNativeResultDocument} from '../../packages/browser-extension/src/hotel/hyatt-native-result-document.js';
import type {HotelBrowserApi,HotelTab} from '../../packages/browser-extension/src/hotel/tabs.js';
const request:HyattRoomSurfaceRequest={source:'hyatt',profile:'probe_test',query:hyattRoomSurfaceQuery,nonce:'a'.repeat(32)};
const seed=()=>({state:'ready' as const,contextStatus:'matched' as const,shape:'empty' as const,
 context:{spiritCode:'miarm',name:'Hyatt Regency Miami',isFuelProperty:false,rootIsFuelProperty:false,checkinDate:'2026-11-23',checkoutDate:'2026-11-26',numRooms:1,numAdults:2,numChildren:0,rateFilter:'standard',currencyCode:'USD',hotelCurrencyCode:'USD',allInPricing:true,includeAllTaxesAndFees:true},
 rooms:[],counts:{roomKeys:0,plansSeen:0,rejectedPlans:0,truncatedRooms:0,truncatedPlans:0},truncated:false,
 native:{attempted:true,outcome:'observed-empty',httpStatus:200,contentType:'json',receivedBytes:16,requestCorrelation:'matched',responseQueryEcho:'unverified'},
 interpretation:{units:'unverified',taxesFees:'unverified',cancellation:'unverified',mealInclusion:'unverified',account:'unverified'}});
function fixture(){
 const calls:string[]=[],targets:any[]=[],owned=new Map<number,HotelTab>(),user={id:91,url:'https://example.invalid/private'};let doc='original',listener:((tab:HotelTab)=>void)|undefined;
 const hooks={permission:async()=>true,windows:async()=>[{id:3,type:'normal'}],create:async()=>{const value={id:37,url:'about:blank'};owned.set(37,value);return value;},update:async()=>{const value={id:37,url:hyattRoomSurfaceUrl,status:'complete'};owned.set(37,value);return value;},get:async(id:number)=>({...owned.get(id)!}),pin:async():Promise<any[]>=>[{documentId:doc,result:'ready'}],seed:async():Promise<any[]>=>[{documentId:doc,result:seed()}],query:async()=>[user,...owned.values()],remove:async(id:number)=>{assert.notEqual(id,user.id);owned.delete(id);}};
 const api:HotelBrowserApi={
  permissions:{contains:async options=>{assert.deepEqual(options,{permissions:['scripting'],origins:['https://www.hyatt.com/*']});calls.push('permission');return hooks.permission();}},
  windows:{getAll:async()=>{calls.push('windows');return hooks.windows();},update:async()=>{throw Error('No focus');}},
  tabs:{onCreated:{addListener:fn=>{calls.push('listen');listener=fn;},removeListener:fn=>{assert.equal(fn,listener);calls.push('unlisten');}},create:async options=>{assert.deepEqual(options,{windowId:3,url:'about:blank',active:false});calls.push('create');return hooks.create();},update:async(id,options)=>{assert.equal(id,37);assert.deepEqual(options,{url:hyattRoomSurfaceUrl});assert.equal(new URL(options.url!).searchParams.has('kids'),false);calls.push('navigate');return hooks.update();},get:async id=>{assert.equal(id,37);calls.push('get');return hooks.get(id);},query:async()=>{calls.push('query');return hooks.query();},remove:async id=>{calls.push('remove-'+id);return hooks.remove(id);}},
  scripting:{executeScript:async(options:any)=>{assert.equal(options.injectImmediately,true);assert.equal(options.target.tabId,37);targets.push(options.target);if(options.func===hyattNativeResultDocument){assert.equal(options.world,'ISOLATED');assert.deepEqual(options.args,[hyattRoomSurfaceUrl]);calls.push('pin');return hooks.pin() as any;}assert.deepEqual(options.target.documentIds,['original']);assert.equal(options.world,'MAIN');assert.equal(options.func,hyattRoomSeedPage);assert.deepEqual(options.args,['native']);calls.push('seed');return hooks.seed() as any;}},
  runtime:{id:'extension',getURL:()=>{throw Error('No UI');},onMessage:{addListener:()=>{},removeListener:()=>{}}},
 };
 return {api,hooks,calls,targets,owned,replace:()=>{doc='replacement';},changeURL:()=>{owned.set(37,{id:37,url:hyattRoomSurfaceUrl+'&kids=0'});},child:()=>{owned.set(38,{id:38,openerTabId:37});listener?.({id:38,openerTabId:37});},run:(signal=new AbortController().signal)=>performHyattRoomSurface(request,api,signal)};
}
async function flush(){for(let i=0;i<200;i++)await Promise.resolve();}
async function drive(t:any,f:ReturnType<typeof fixture>,signal?:AbortSignal){let done=false;const pending=f.run(signal).finally(()=>{done=true;});for(let i=0;i<285&&!done;i++){await flush();if(!done)t.mock.timers.tick(250);}assert.ok(done,'flow must be bounded');const result=await pending;assert.ok(validHyattRoomSurfaceResult(result,request),JSON.stringify(result));return result;}
test('single fixed inactive navigation; isolated pins surround one MAIN native read; only owned cleanup',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-17T00:00:00Z')});const f=fixture(),page=f.hooks.seed;f.hooks.seed=async()=>{f.child();return page();};const result=await drive(t,f);
 assert.equal(result.outcome,'observed');assert.equal(result.stage,'complete');assert.deepEqual(result.seed,seed());
 assert.equal(f.calls.filter(v=>v==='create').length,1);assert.equal(f.calls.filter(v=>v==='navigate').length,1);assert.equal(f.calls.filter(v=>v==='seed').length,1);assert.equal(f.calls.filter(v=>v==='pin').length,4);
 assert.ok(f.targets.slice(2).every(target=>target.documentIds?.[0]==='original'));assert.ok(f.calls.includes('remove-37'));assert.ok(f.calls.includes('remove-38'));assert.ok(!f.calls.includes('remove-91'));assert.equal(f.calls.at(-1),'unlisten');
 for(const key of ['propertyVerification','queryVerification','priceVerification','childOccupancyVerification'] as const)assert.equal(result[key],'unverified');assert.doesNotMatch(JSON.stringify(result),/private|original/);
});
test('seed original-document drift, exact URL drift and malformed data fail closed without rereading',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-17T00:00:00Z')});
 for(const phase of ['seed'] as const)for(const mode of ['document','url','row-document','malformed','exception','context']){
  const f=fixture(),page=f.hooks[phase];f.hooks[phase]=async()=>{if(mode==='exception')throw Error('PRIVATE exception');const rows=await page();if(mode==='document')f.replace();if(mode==='url')f.changeURL();if(mode==='row-document')rows[0].documentId='replacement';if(mode==='malformed')rows[0].result.secret='PRIVATE';if(mode==='context')rows[0].result={...seed(),state:'ready',contextStatus:'missing',shape:'missing',context:{...seed().context,numChildren:null},native:{attempted:false,outcome:'context-missing',httpStatus:null,contentType:'unverified',receivedBytes:0,requestCorrelation:'unverified',responseQueryEcho:'unverified'}};return rows;};
  const result=await drive(t,f);if(mode==='context'&&phase==='seed'){assert.equal(result.outcome,'observed');assert.equal(result.seed!.contextStatus,'missing');assert.deepEqual(result.seed!.rooms,[]);}else{assert.equal(result.outcome,mode==='malformed'?'invalid-response':mode==='exception'?'network-error':'context-changed');assert.equal(result.seed,null);}assert.equal(f.calls.filter(v=>v===phase).length,1);assert.ok(result.cleanupComplete);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
 }
});
test('loading/missing initial documents wait only twelve seconds, consecutive pins reset, and untrusted origin fails',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-17T00:00:00Z')});
 for(const mode of ['loading','missing','forever','alternating','untrusted']){const f=fixture(),pin=f.hooks.pin,get=f.hooks.get;let count=0;if(mode==='missing'||mode==='forever')f.hooks.get=async id=>mode==='forever'||count++<2?{id,status:'loading'}:get(id);else f.hooks.pin=async()=>mode==='alternating'?[{documentId:count++%2?'first':'second',result:'ready'}]:mode==='untrusted'?[{documentId:'original',result:'untrusted'}]:count++<2?[{documentId:'original',result:'loading'}]:pin();const result=await drive(t,f);assert.equal(result.outcome,mode==='forever'||mode==='alternating'?'timeout':mode==='untrusted'?'context-changed':'observed');if(['forever','alternating','untrusted'].includes(mode)){assert.equal(f.calls.includes('seed'),false);if(mode!=='untrusted')assert.equal(result.elapsedMs,12000);}assert.ok(result.cleanupComplete);}
});
test('hung read and cancel suppress late success; absolute global deadline rejects an immediately returned late read',async t=>{
 const now=Date.parse('2026-09-17T00:00:00Z');t.mock.timers.enable({apis:['Date','setTimeout'],now});
 for(const cancel of [false,true]){const f=fixture(),controller=new AbortController();let resolve!:(rows:any[])=>void;f.hooks.seed=()=>new Promise(yes=>{resolve=yes;});const pending=f.run(controller.signal);await flush();t.mock.timers.tick(250);await flush();assert.equal(f.calls.filter(v=>v==='seed').length,1);if(cancel)controller.abort();else t.mock.timers.tick(25000);await flush();const result=await pending;assert.equal(result.outcome,cancel?'cancelled':'timeout');assert.equal(result.seed,null);assert.ok(result.cleanupComplete);assert.ok(validHyattRoomSurfaceResult(result,request));const saved=JSON.stringify(result),count=f.calls.length;resolve([{documentId:'original',result:seed()}]);await flush();assert.equal(JSON.stringify(result),saved);assert.equal(f.calls.length,count);}
 const f=fixture();f.hooks.seed=async()=>{t.mock.timers.setTime(Date.now()+60000);return [{documentId:'original',result:seed()}];};const late=await drive(t,f);assert.equal(late.outcome,'timeout');assert.equal(late.seed,null);
});
test('cancellation before work, missing permission/browser, invalid query/profile/action do not navigate',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-17T00:00:00Z')});
 for(const mode of ['permission','browser','cancel']){const f=fixture(),controller=new AbortController();if(mode==='permission')f.hooks.permission=async()=>false;else if(mode==='browser')f.hooks.windows=async()=>[];else controller.abort();const result=await drive(t,f,controller.signal);assert.equal(result.outcome,mode==='permission'?'permission-required':mode==='browser'?'browser-required':'cancelled');assert.equal(f.calls.includes('create'),false);}
 const f=fixture();for(const invalid of [{...request,url:hyattRoomSurfaceUrl},{...request,action:'click'},{...request,query:{...request.query,checkIn:'2026-11-24'}},{...request,query:{...request.query,payment:'cash'}},{...request,query:{...request.query,kids:0}},{...request,profile:'../private'},{...request,nonce:'bad'}]){assert.equal(validHyattRoomSurfaceRequest(invalid),false);await assert.rejects(performHyattRoomSurface(invalid as any,f.api,new AbortController().signal));}assert.deepEqual(f.calls,[]);
});
test('absolute per-read lease rejects late seed or pin despite early global deadline and delayed timers',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-17T00:00:00Z')});
 for(const phase of ['seed','pin'] as const){const f=fixture(),read=f.hooks[phase];f.hooks[phase]=async()=>{t.mock.timers.setTime(Date.now()+(phase==='seed'?25001:2501));return read();};const result=await drive(t,f);assert.equal(result.outcome,'timeout');assert.equal(result.seed,null);assert.ok(result.cleanupComplete);assert.ok(result.elapsedMs<60000);if(phase==='pin')assert.equal(f.calls.includes('seed'),false);}
});
test('cleanup failure cannot carry evidence or pass success and closed result corruption is rejected',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-17T00:00:00Z')});const f=fixture();f.hooks.remove=async()=>{throw Error('PRIVATE failure');};const bad=await drive(t,f);assert.equal(bad.outcome,'cleanup-failed');assert.equal(bad.seed,null);assert.equal(bad.cleanupComplete,false);
 const good=await drive(t,fixture());for(const patch of [{secret:'PRIVATE'},{elapsedMs:Infinity},{elapsedMs:-1},{elapsedMs:70001},{seed:null},{stage:'native'},{stage:['complete']},{outcome:['observed']},{cleanupComplete:false},{profile:'other'},{propertyVerification:'verified'},{queryVerification:'verified'},{priceVerification:'verified'},{childOccupancyVerification:'verified'},{seed:{...seed(),body:'PRIVATE'}},{seed:{...seed(),native:null}}])assert.equal(validHyattRoomSurfaceResult({...good,...patch},request),false);
 assert.equal(validHyattRoomSurfaceResult({...good,outcome:'timeout',stage:'native'},request),false);
 const failed={...good,outcome:'timeout',stage:'settle',seed:null};assert.equal(validHyattRoomSurfaceResult(failed,request),true);
 assert.equal(validHyattRoomSurfaceResult({...failed,stage:['settle']},request),false);assert.equal(validHyattRoomSurfaceResult({...failed,outcome:['timeout']},request),false);
});

 test('native request failure is diagnostic evidence with no rates or query/price proof',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-17T00:00:00Z')});
  const f=fixture();f.hooks.seed=async()=>[{documentId:'original',result:{...seed(),shape:'missing',native:{attempted:true,outcome:'request-failed',httpStatus:403,contentType:'other',receivedBytes:0,requestCorrelation:'unverified',responseQueryEcho:'unverified'}}}];
  const r=await drive(t,f);assert.equal(r.outcome,'observed');assert.equal(r.seed!.native!.outcome,'request-failed');assert.deepEqual(r.seed!.rooms,[]);assert.equal(r.queryVerification,'unverified');assert.equal(r.priceVerification,'unverified');assert.ok(r.cleanupComplete);assert.equal(f.calls.filter(v=>v==='seed').length,1);
 });
