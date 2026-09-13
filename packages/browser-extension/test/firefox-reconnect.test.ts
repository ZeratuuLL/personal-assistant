import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {build} from 'esbuild';
test('packaged Firefox worker opens no WebSocket while absent and reconnects once listener appears',async()=>{
 const built=await build({entryPoints:['packages/browser-extension/src/worker.ts'],bundle:true,write:false,platform:'browser',format:'iife',target:'firefox155',define:{PA_FIREFOX:'true'},logLevel:'silent'});
 let available=false,pending=false,probes=0,sockets=0;let finish:(r:Response)=>void=()=>{};const timers:Function[]=[];const alarms:Function[]=[];
 const event={addListener:()=>{}};
 class Socket {static CONNECTING=0;static OPEN=1;readyState=0;constructor(){sockets++;}}
 const browser={browserAction:{setBadgeText:async()=>{}},windows:{getAll:async()=>[]},runtime:{onInstalled:event,onStartup:event},alarms:{get:async()=>({}),create:async()=>{},onAlarm:{addListener:(fn:Function)=>alarms.push(fn)}}};
 vm.runInNewContext(built.outputFiles[0]!.text,{browser,BRIDGE:{url:'ws://127.0.0.1:45678/browser',token:'SYNTHETIC'},WebSocket:Socket,URL,AbortSignal,setInterval:(fn:Function)=>{timers.push(fn);return 1;},clearInterval:()=>{},setTimeout,clearTimeout,fetch:async()=>{probes++;if(pending)return new Promise<Response>(resolve=>{finish=resolve;});if(!available)throw Error('absent');return new Response(null,{status:404});}});
 const settle=()=>new Promise(resolve=>setImmediate(resolve));await settle();assert.equal(sockets,0);
 for(let i=0;i<4;i++){timers[0]!();await settle();}assert.equal(probes,5);assert.equal(sockets,0);
 pending=true;timers[0]!();await settle();const before=probes;timers[0]!();alarms[0]!({name:'local-reconnect'});await settle();assert.equal(probes,before,'one probe in flight');assert.equal(sockets,0);
 available=true;finish(new Response(null,{status:404}));await settle();assert.equal(sockets,1);
 timers[0]!();alarms[0]!({name:'local-reconnect'});await settle();assert.equal(sockets,1,'one connecting socket');
});
