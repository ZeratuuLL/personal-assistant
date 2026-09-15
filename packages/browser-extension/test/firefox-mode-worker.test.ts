import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {build} from 'esbuild';
import {firefoxModeCapability} from '../src/firefox-mode.js';
test('packaged Firefox worker refuses unsupported mode/action and mismatched negotiated mode without touching a page',async()=>{
 const built=await build({entryPoints:['packages/browser-extension/src/worker.ts'],bundle:true,write:false,platform:'browser',format:'iife',target:'firefox155',define:{PA_FIREFOX:'true'},logLevel:'silent'});
 let socket!:Socket,containerCalls=0,fetches=0;const sent:Record<string,any>[]=[],event={addListener:()=>{}};
 class Socket {
  static CONNECTING=0;static OPEN=1;readyState=1;
  onopen!:()=>void;onmessage!:(e:{data:string})=>Promise<void>;
  constructor(){socket=this;}send(text:string){sent.push(JSON.parse(text));}
 }
 const browser={browserAction:{setBadgeText:async()=>{}},windows:{getAll:async()=>[]},runtime:{onInstalled:event,onStartup:event},alarms:{get:async()=>({}),create:async()=>{},onAlarm:event},contextualIdentities:{query:async()=>{containerCalls++;throw Error('page work must not begin');}}};
 vm.runInNewContext(built.outputFiles[0]!.text,{browser,BRIDGE:{url:'ws://127.0.0.1:45678/browser',token:'a'.repeat(64)},WebSocket:Socket,URL,AbortSignal,AbortController,setInterval:()=>1,clearInterval:()=>{},setTimeout,clearTimeout,fetch:async()=>{fetches++;return new Response(null,{status:404});}});
 await new Promise(r=>setImmediate(r));socket.onopen();assert.ok(sent[0]!.capabilities.includes(firefoxModeCapability));
 const receive=(m:unknown)=>socket.onmessage({data:JSON.stringify(m)});
 await receive({type:'ready',runtimeMode:'headless'});
 for(const [mode,action] of [['headless','manual'],['headless','recover'],['headed','check']] as const){
  const request={action,source:'delta',profile:'fixture',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},...(action==='recover'?{credential:{username:'SYNTHETIC',password:'SYNTHETIC'}}:{})};
  await receive({type:'account-command',id:'b'.repeat(32),request,runtimeMode:mode});
  assert.equal(sent.at(-1)!.ok,false);assert.equal(sent.at(-1)!.type,'account-result');
 }
 const before=fetches;await receive({type:'command',id:'c'.repeat(32),operation:'delta-resources',source:'delta',profile:'fixture'});
 assert.equal(fetches,before,'legacy unscoped commands must not fetch in Firefox');
 assert.equal(containerCalls,0);assert.equal(sent.filter(m=>m.type==='account-progress').length,0);
});
