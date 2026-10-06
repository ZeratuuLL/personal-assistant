import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {buildSync} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
import {renderProbePage} from './render-probe-page.js';
import {performRenderProbe,validRenderProbeRequest,validRenderProbeResult,type RenderProbeRequest,type RenderProbeResult} from './render-probe-flow.js';
import {hyattPublicResultsUrl} from '../../packages/browser-extension/src/hotel/hyatt-public-query.js';
import {hyattNativeResultDocument} from '../../packages/browser-extension/src/hotel/hyatt-native-result-document.js';
import type {HotelBrowserApi,HotelTab} from '../../packages/browser-extension/src/hotel/tabs.js';

const request:RenderProbeRequest={source:'hyatt',profile:'probe_test',query:{destination:'Miami',checkIn:'2099-11-23',checkOut:'2099-11-26',adults:2},nonce:'a'.repeat(32)};
const href=hyattPublicResultsUrl(request.query)!;
const compiled=buildSync({entryPoints:[fileURLToPath(new URL('./render-probe-page.ts',import.meta.url))],write:false,bundle:true,platform:'browser',format:'iife',globalName:'probe',logLevel:'silent'});
const context=vm.createContext({});vm.runInContext(compiled.outputFiles[0]!.text,context);const serialized=vm.runInContext('probe.renderProbePage.toString()',context) as string;assert.doesNotMatch(serialized,/__name|probe\./);
function pageFixture(){
 const dom=new JSDOM('<p>PRIVATE PAGE DATA</p>',{url:href,runScripts:'outside-only'}),w=dom.window,frames=new Map<number,FrameRequestCallback>(),timers=new Map<number,()=>void>();let now=0;
 Object.defineProperty(w.document,'readyState',{get:()=>'complete',configurable:true});Object.defineProperty(w.document,'visibilityState',{get:()=>'hidden',configurable:true});
 Object.defineProperty(w.performance,'now',{value:()=>now});w.requestAnimationFrame=callback=>{frames.set(1,callback);return 1;};w.cancelAnimationFrame=id=>{frames.delete(id);};
 w.setTimeout=((callback:()=>void,delay:number)=>{assert.equal(delay,0);timers.set(2,callback);return 2;}) as typeof w.setTimeout;w.clearTimeout=(id:number)=>{timers.delete(id);};
 for(const key of ['localStorage','sessionStorage','fetch','XMLHttpRequest'])Object.defineProperty(w,key,{get(){throw Error('No private state or network');}});
 for(const key of ['cookie','body','documentElement'])Object.defineProperty(w.document,key,{get(){throw Error('No page data or traversal');},configurable:true});
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());
 return {w,frames,timers,navigate:(url:string)=>dom.reconfigure({url}),run:(action:'arm'|'sample'|'final',nonce=request.nonce)=>JSON.parse(JSON.stringify(fn(href,nonce,action))),advance:(ms:number)=>{now=ms;},close:()=>{for(const key of ['cookie','body','documentElement'])Reflect.deleteProperty(w.document,key);dom.window.close();}};
}
test('serialized arm returns synchronously and independent callbacks retain their first delivery times through the first read',()=>{
 for(const delivered of ['none','raf','timer','both']){
  const f=pageFixture();try{const arm=f.run('arm');assert.equal(arm.state,'armed');assert.equal(arm.present,true);assert.deepEqual([arm.rafFired,arm.timerFired],[false,false]);assert.equal(f.frames.size,1);assert.equal(f.timers.size,1);
   const frame=f.frames.get(1)!,timer=f.timers.get(2)!;f.advance(35);if(delivered==='raf'||delivered==='both')frame(35);f.advance(70);if(delivered==='timer'||delivered==='both')timer();
   const first=f.run('sample');assert.equal(first.state,'sampled');assert.equal(first.present,true);assert.equal(first.rafFirstMs,delivered==='raf'||delivered==='both'?35:null);assert.equal(first.timerFirstMs,delivered==='timer'||delivered==='both'?70:null);assert.equal(f.frames.size,1);assert.equal(f.timers.size,1);
   f.advance(100);if(first.rafFired)frame(100);if(first.timerFired)timer();assert.deepEqual(f.run('final'),first);assert.equal(f.frames.size,0);assert.equal(f.timers.size,0);frame(100);timer();assert.equal(f.run('sample').state,'state-absent');assert.equal(Object.hasOwn(f.w,'__hotel_render_probe_'+request.nonce),false);assert.doesNotMatch(JSON.stringify(first),/PRIVATE|2099|Miami|https|aaaa/);
  }finally{f.close();}
 }
});
test('second snapshot observes delivery after first snapshot, while absent state and duplicate arm never fabricate a measurement',()=>{
 const f=pageFixture();try{assert.equal(f.run('sample').state,'state-absent');assert.equal(f.run('final').state,'state-absent');f.run('arm');assert.equal(f.run('arm').state,'state-conflict');assert.equal(f.frames.size,1);assert.equal(f.run('sample').timerFired,false);f.advance(8000);f.timers.get(2)!();const last=f.run('final');assert.equal(last.timerFired,true);assert.equal(last.timerFirstMs,8000);assert.equal(last.rafFired,false);assert.equal(f.run('sample').present,false);}finally{f.close();}
});
test('serialized document and exact URL changes invalidate state; final read still cancels original callbacks',()=>{
 for(const mode of ['url','document','loading']){
  const f=pageFixture();try{f.run('arm');if(mode==='url')f.navigate(href+'&changed=1');if(mode==='document')Object.getOwnPropertyDescriptor(f.w,'__hotel_render_probe_'+request.nonce)!.value.document=f.w.document.implementation.createHTMLDocument();if(mode==='loading')Object.defineProperty(f.w.document,'readyState',{get:()=>'loading'});
   const result=f.run('final');assert.equal(result.state,'context-changed');assert.equal(result.present,false);assert.deepEqual([result.rafFirstMs,result.timerFirstMs],[null,null]);assert.equal(f.frames.size,0);assert.equal(f.timers.size,0);assert.equal(Object.hasOwn(f.w,'__hotel_render_probe_'+request.nonce),false);
  }finally{f.close();}
 }
});

const snapshot=()=>({present:true,rafFired:false,rafFirstMs:null,timerFired:false,timerFirstMs:null,visibilityState:'hidden' as const,readyState:'complete' as const});
function flowFixture(){
 const calls:string[]=[],measurements:{action:string;at:number;target:any}[]=[],targets:any[]=[],owned=new Map<number,HotelTab>();const user={id:91,url:'https://example.invalid/private'};let doc='original',listener:((tab:HotelTab)=>void)|undefined;
 const hooks={
  permission:async()=>true,windows:async()=>[{id:3,type:'normal'}],
  create:async()=>{const value={id:37,url:'about:blank'};owned.set(37,value);return value;},
  update:async()=>{const value={id:37,url:href+'&kids=0',status:'complete'};owned.set(37,value);return value;},
  get:async(id:number)=>({...owned.get(id)!}),
  pin:async()=>[{documentId:doc,result:'ready'}],
  page:async(action:string):Promise<any[]>=>[{documentId:doc,result:{state:action==='arm'?'armed':'sampled',...snapshot()}}],
  query:async()=>[user,...owned.values()],remove:async(id:number)=>{assert.notEqual(id,user.id);owned.delete(id);},
 };
 const api:HotelBrowserApi={
  permissions:{contains:async options=>{calls.push('permission');assert.deepEqual(options,{permissions:['scripting'],origins:['https://www.hyatt.com/*']});return hooks.permission();}},
  windows:{getAll:async()=>{calls.push('windows');return hooks.windows();},update:async()=>{throw Error('No window focus');}},
  tabs:{onCreated:{addListener:fn=>{calls.push('listen');listener=fn;},removeListener:fn=>{assert.equal(fn,listener);calls.push('unlisten');}},create:async options=>{assert.deepEqual(options,{windowId:3,url:'about:blank',active:false});calls.push('create');return hooks.create();},update:async(id,options)=>{assert.equal(id,37);assert.deepEqual(options,{url:href});calls.push('navigate');return hooks.update();},get:async id=>{assert.equal(id,37);calls.push('get');return hooks.get(id);},query:async()=>{calls.push('query');return hooks.query();},remove:async id=>{calls.push('remove-'+id);return hooks.remove(id);}},
  scripting:{executeScript:async(options:any)=>{assert.equal(options.world,'ISOLATED');assert.equal(options.injectImmediately,true);assert.equal(options.target.tabId,37);targets.push(options.target);if(options.func===hyattNativeResultDocument){calls.push('pin');return hooks.pin() as any;}assert.equal(options.func,renderProbePage);assert.deepEqual(options.target.documentIds,['original']);assert.deepEqual(options.args.slice(0,2),[href+'&kids=0',request.nonce]);const action=options.args[2];calls.push(action);measurements.push({action,at:Date.now(),target:options.target});return hooks.page(action) as any;}},
  runtime:{id:'extension',getURL:()=>{throw Error('No UI');},onMessage:{addListener:()=>{},removeListener:()=>{}}},
 };
 return {api,hooks,calls,measurements,targets,owned,replace:(next='replacement')=>{doc=next;},changeURL:()=>{owned.set(37,{id:37,url:href+'&changed=1'});},child:()=>{owned.set(38,{id:38,openerTabId:37});listener?.({id:38,openerTabId:37});},run:(signal=new AbortController().signal)=>performRenderProbe(request,api,signal)};
}
async function flush(){for(let i=0;i<180;i++)await Promise.resolve();}
async function drive(t:any,f:ReturnType<typeof flowFixture>,signal?:AbortSignal){let done=false;const pending=f.run(signal).finally(()=>{done=true;});for(let i=0;i<245&&!done;i++){await flush();if(!done)t.mock.timers.tick(250);}assert.ok(done,'bounded flow must settle');const result=await pending;assert.ok(validRenderProbeResult(result,request),JSON.stringify(result));return result;}

test('owned inactive flow pins exact original document around arm and both timed samples, then closes only owned descendants',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=flowFixture(),page=f.hooks.page;f.hooks.page=async action=>{if(action==='arm')f.child();return page(action);};const result=await drive(t,f);
 assert.equal(result.outcome,'sampled');assert.equal(result.cleanupComplete,true);assert.equal(result.stage,'complete');assert.deepEqual(f.measurements.map(value=>value.action),['arm','sample','final']);assert.equal(result.arm!.dispatchedAtMs,250);assert.deepEqual(result.samples.map(value=>value.requestedAtMs),[2000,10000]);assert.deepEqual(result.samples.map(value=>value.dispatchedAtMs-result.arm!.dispatchedAtMs),[2000,10000]);assert.ok(result.samples.every(value=>!value.rafFired&&!value.timerFired&&value.present));assert.equal(f.calls.filter(value=>value==='create').length,1);assert.equal(f.calls.filter(value=>value==='navigate').length,1);assert.equal(f.calls.filter(value=>value==='pin').length,8);assert.equal(f.calls.includes('remove-37'),true);assert.equal(f.calls.includes('remove-38'),true);assert.equal(f.calls.includes('remove-91'),false);assert.equal(f.calls.at(-1),'unlisten');assert.ok(f.targets.slice(2).every(target=>target.documentIds?.[0]==='original'));assert.doesNotMatch(JSON.stringify(result),/https|Miami|2099|original|replacement|aaaa/);
});
test('actual dispatch and return offsets expose read latency and late samples without claiming exact callback scheduling',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=flowFixture(),page=f.hooks.page;f.hooks.page=async action=>{t.mock.timers.tick(75);return page(action);};const result=await drive(t,f);assert.equal(result.outcome,'sampled');assert.equal(result.arm!.roundTripMs,75);assert.ok(result.samples.every(value=>value.roundTripMs===75&&value.dispatchedAtMs>=result.arm!.dispatchedAtMs+value.requestedAtMs&&value.returnedAtMs===value.dispatchedAtMs+75));assert.ok(result.elapsedMs>=result.samples[1]!.returnedAtMs);
 const schedule=setTimeout;t.mock.method(globalThis,'setTimeout',((callback:any,ms?:number,...args:any[])=>schedule(callback,ms===2000?5000:ms,...args)) as typeof setTimeout);
 const late=await drive(t,flowFixture());assert.equal(late.outcome,'sampled');assert.equal(late.samples[0]!.dispatchedAtMs-late.arm!.dispatchedAtMs,5000);assert.equal(late.samples[1]!.dispatchedAtMs-late.arm!.dispatchedAtMs,10000);
});
test('missing state, changed documents and query drift invalidate the measurement and never retry a script',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const mode of ['absent','arm-document','final-document','url','malformed','rejected']){
  const f=flowFixture(),page=f.hooks.page;f.hooks.page=async action=>{const rows=await page(action);if(mode==='absent'&&action==='sample')rows[0]!.result={state:'state-absent',...snapshot(),present:false};if(mode==='arm-document'&&action==='arm'||mode==='final-document'&&action==='final')f.replace();if(mode==='url'&&action==='sample')f.changeURL();if(mode==='malformed'&&action==='arm')rows[0]!.result.secret='private';if(mode==='rejected')throw Error('PRIVATE exception');return rows;};
  const result=await drive(t,f);assert.equal(result.outcome,mode==='absent'?'state-absent':mode==='malformed'?'invalid-response':mode==='rejected'?'network-error':'context-changed');assert.equal(result.cleanupComplete,true);assert.equal(f.measurements.length,mode==='final-document'?3:mode==='absent'||mode==='url'?2:1);assert.equal(f.calls.includes('remove-37'),true);assert.doesNotMatch(JSON.stringify(result),/PRIVATE|private|secret/);
 }
});
test('pending navigation and loading documents settle normally; never-ready navigation stops within twelve seconds',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const mode of ['pending','loading','missing-url','forever']){const f=flowFixture(),get=f.hooks.get,pin=f.hooks.pin;let reads=0;
  if(mode==='missing-url')f.hooks.get=async id=>reads++<2?{id,status:'loading'}:get(id);else if(mode!=='loading')f.hooks.get=async id=>({...await get(id),...(mode==='forever'||reads++<2?{pendingUrl:href}:{})});else f.hooks.pin=async()=>reads++<2?[{documentId:'original',result:'loading'}]:pin();
  const result=await drive(t,f);assert.equal(result.outcome,mode==='forever'?'timeout':'sampled');if(mode==='forever'){assert.equal(result.stage,'settle');assert.equal(result.arm,null);assert.equal(result.elapsedMs,12000);assert.equal(f.measurements.length,0);}assert.equal(result.cleanupComplete,true);
 }
});
test('a hung measurement gets a short read bound, late settlement changes nothing, and cancellation destroys owned residue',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const cancel of [false,true]){const f=flowFixture(),controller=new AbortController();let resolve!:(rows:any[])=>void;f.hooks.page=()=>new Promise(yes=>{resolve=yes;});const pending=f.run(controller.signal);await flush();t.mock.timers.tick(250);await flush();assert.equal(f.measurements.length,1);if(cancel)controller.abort();else t.mock.timers.tick(2500);await flush();const result=await pending;assert.equal(result.outcome,cancel?'cancelled':'timeout');assert.equal(result.stage,cancel?'cleanup':'arm');assert.equal(result.arm,null);assert.equal(result.cleanupComplete,true);assert.ok(validRenderProbeResult(result,request));const frozen=JSON.stringify(result),count=f.calls.length;resolve([{documentId:'original',result:{state:'armed',...snapshot()}}]);await flush();assert.equal(JSON.stringify(result),frozen);assert.equal(f.calls.length,count);}
});
test('the forty-five-second controller cap bounds withheld sample pacing and still performs owned cleanup',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const schedule=setTimeout;
 t.mock.method(globalThis,'setTimeout',((callback:any,ms?:number,...args:any[])=>schedule(callback,ms===2000?50000:ms,...args)) as typeof setTimeout);
 const f=flowFixture(),result=await drive(t,f);assert.equal(result.outcome,'timeout');assert.equal(result.elapsedMs,45000);assert.equal(result.cleanupComplete,true);assert.equal(f.calls.includes('remove-37'),true);assert.equal(f.measurements.length,1);assert.equal(result.stage,'sample-2000');
});
test('permission absence and browser absence avoid opening; invalid requests avoid all API work',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});for(const mode of ['permission','browser']){const f=flowFixture();if(mode==='permission')f.hooks.permission=async()=>false;else f.hooks.windows=async()=>[];const result=await drive(t,f);assert.equal(result.outcome,mode==='permission'?'permission-required':'browser-required');assert.equal(f.calls.includes('create'),false);assert.equal(result.cleanupComplete,true);}
 const f=flowFixture();for(const invalid of [{...request,nonce:'a'.repeat(64)},{...request,profile:'INVALID'},{...request,query:{...request.query,adults:0}},{...request,url:href}]){assert.equal(validRenderProbeRequest(invalid),false);await assert.rejects(performRenderProbe(invalid as any,f.api,new AbortController().signal));}assert.deepEqual(f.calls,[]);
});
test('cleanup failure remains a valid failure artifact and can never be sampled success',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});for(const hang of [false,true]){const f=flowFixture();if(hang)f.hooks.query=()=>new Promise(()=>{});else f.hooks.remove=async()=>{throw Error('PRIVATE remove error');};const result=await drive(t,f);assert.equal(result.outcome,'cleanup-failed');assert.equal(result.stage,'cleanup');assert.equal(result.cleanupComplete,false);assert.equal(result.samples.length,2);assert.equal(validRenderProbeResult({...result,outcome:'sampled',stage:'complete'},request),false);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);}
});
test('closed result validator rejects extra/private fields, impossible flags, bad ordering and unbounded numbers',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const result=await drive(t,flowFixture());
 const change=(edit:(r:RenderProbeResult)=>void)=>{const value=structuredClone(result);edit(value);assert.equal(validRenderProbeResult(value,request),false,JSON.stringify(value));};
 for(const key of ['url','nonce','query'])change(value=>{(value as any)[key]='PRIVATE';});
 change(value=>{value.stage='other' as any;});change(value=>{value.outcome='other' as any;});change(value=>{value.cleanupComplete=false;});change(value=>{value.arm=null;});change(value=>{value.arm!.present=false;});change(value=>{value.samples.pop();});change(value=>{value.samples.push(value.samples[1]!);});change(value=>{value.samples.reverse();});change(value=>{value.samples[0]!.present=false;});change(value=>{value.samples[0]!.rafFired=true;});change(value=>{value.samples[0]!.timerFirstMs=0;});change(value=>{(value.samples[0] as any).body='PRIVATE';});
 for(const bad of [-1,60001,NaN,Infinity,1.5]){change(value=>{value.elapsedMs=bad;});change(value=>{value.samples[0]!.dispatchedAtMs=bad;});change(value=>{value.samples[0]!.rafFired=true;value.samples[0]!.rafFirstMs=bad;});}
 change(value=>{value.samples[0]!.returnedAtMs=value.samples[0]!.dispatchedAtMs-1;});change(value=>{value.samples[0]!.roundTripMs=1;});assert.equal(validRenderProbeResult(result,{source:'hyatt',profile:'different'}),false);
});
