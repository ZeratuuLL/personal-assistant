import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {build} from 'esbuild';
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};}
const turn=()=>new Promise(r=>setImmediate(r));
export async function workerFixture({removeRejects=false}={}){
 const sent:any[]=[],timers=new Set<ReturnType<typeof setTimeout>>();let socket!:Socket,removeCalls=0;
 const navigation=deferred(),navigationGate=deferred(),removal=deferred(),removalGate=deferred();
 const event={addListener(){},removeListener(){}};
 class Socket {
  static CONNECTING=0;static OPEN=1;readyState=1;
  onopen!:()=>void;onmessage!:(e:{data:string})=>Promise<void>;constructor(){socket=this;}send(text:string){sent.push(JSON.parse(text));}
 }
 const browser={
  browserAction:{setBadgeText:async()=>{}},permissions:{contains:async()=>true},
  windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>{}},
  runtime:{onInstalled:event,onStartup:event},alarms:{get:async()=>({}),create:async()=>{},onAlarm:event},
  contextualIdentities:{query:async()=>[{name:'pa:delta:fixture',cookieStoreId:'firefox-container-1'}]},
  tabs:{onUpdated:event,create:async()=>({id:2,windowId:1}),
   update:async()=>{navigation.resolve();await navigationGate.promise;return {id:2,windowId:1};},
   remove:async()=>{removeCalls++;removal.resolve();await removalGate.promise;if(removeRejects)throw Error('synthetic browser removal failure');},
   get:async()=>removeRejects?{id:2,windowId:1}:undefined,
  },
 };
 vm.runInNewContext((await build({entryPoints:['packages/browser-extension/src/worker.ts'],bundle:true,write:false,platform:'browser',format:'iife',target:'firefox155',define:{PA_FIREFOX:'true'},logLevel:'silent'})).outputFiles[0]!.text,{
  browser,BRIDGE:{url:'ws://127.0.0.1:45678/browser',token:'a'.repeat(64)},WebSocket:Socket,URL,AbortSignal,AbortController,TextDecoder,TextEncoder,performance,
  setInterval:()=>1,clearInterval(){},setTimeout:(fn:()=>void,ms:number)=>{const timer=setTimeout(fn,ms);timers.add(timer);return timer;},clearTimeout,
  fetch:async()=>new Response(null,{status:404}),
 });
 await turn();socket.onopen();
 const receive=(message:unknown)=>socket.onmessage({data:JSON.stringify(message)});
 await receive({type:'ready',runtimeMode:'headless'});
 const id='b'.repeat(32),scope={id,source:'delta',profile:'fixture',runtimeMode:'headless'};
 const command={type:'account-command',id,runtimeMode:'headless',request:{action:'delta-dom-search',source:'delta',profile:'fixture',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},query:{origin:'SEA',destination:'LAX',depart:'2026-12-18',returnDate:null,outboundFlight:null,outboundFare:null}}};
 return {sent,receive,command,scope,navigation,navigationGate,removal,removalGate,get removeCalls(){return removeCalls;},cleanup(){navigationGate.resolve();removalGate.resolve();for(const timer of timers)clearTimeout(timer);}};
}


test('packaged Firefox cancellation is scoped and waits for delayed owned-tab removal',{timeout:5000},async t=>{
 const f=await workerFixture();t.after(()=>f.cleanup());
 let settled=false;const operation=f.receive(f.command).then(()=>{settled=true;});
 await f.navigation.promise;
 for(const change of [{id:'c'.repeat(32)},{source:'united'},{profile:'other'},{runtimeMode:'headed'}]){
  await f.receive({type:'account-cancel',...f.scope,...change});
  assert.equal(f.removeCalls,0,'wrong request or mode must not cancel the owned tab');
 }
 await f.receive({type:'account-cancel',...f.scope});await f.removal.promise;
 f.navigationGate.resolve();await turn();
 assert.equal(settled,false);assert.equal(f.sent.filter(m=>m.type==='account-result').length,0);
 f.removalGate.resolve();await operation;
 assert.equal(f.removeCalls,1);assert.equal(f.sent.at(-1).type,'account-result');assert.equal(f.sent.at(-1).ok,true);assert.equal(f.sent.at(-1).cleanupComplete,true);
 assert.equal(f.sent.filter(m=>m.type==='account-progress').length,0);
});

test('packaged Firefox does not claim cleanup when removal of its still-existing tab fails',{timeout:5000},async t=>{
 const f=await workerFixture({removeRejects:true});t.after(()=>f.cleanup());
 const operation=f.receive(f.command);await f.navigation.promise;
 await f.receive({type:'account-cancel',...f.scope});await f.removal.promise;
 f.navigationGate.resolve();f.removalGate.resolve();await operation;
 assert.equal(f.sent.at(-1).type,'account-result');assert.equal(f.sent.at(-1).cleanupComplete,false);
});
