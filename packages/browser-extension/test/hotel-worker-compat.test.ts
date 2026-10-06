
import {ihgPriceResultMatchesRequest,ihgPriceVersion} from '../src/hotel/providers/ihg/protocol.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import {webcrypto} from 'node:crypto';
import {build} from 'esbuild';
import {hotelProtocolVersion,hotelCapabilities} from '../src/hotel/protocol.js';
import {marriottPublicPriceVersion} from '../src/hotel/providers/marriott/protocol.js';

test('r4 actual bundled worker discards invalid public flow diagnostics in its match-failure replacement',async()=>{
 const bundle=await build({entryPoints:['packages/browser-extension/src/hotel/worker.ts'],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent',plugins:[{name:'invalid-public-flow',setup(builder){builder.onLoad({filter:/providers\/marriott\/search\.ts$/},()=>({contents:`export async function performMarriottPublicPriceSearch(r){return {cleanupComplete:true,result:{kind:'marriott-public-prices-v1',source:r.source,profile:r.profile,query:r.query,status:'timeout',resolvedDestination:null,choices:[],page:null,diagnostic:{stage:'unsafe-private-location'}}}}`,loader:'ts'}));}}]});
 const sent:any[]=[],sockets:any[]=[],event={addListener(){},removeListener(){}};
 class Socket{static OPEN=1;readyState=1;onopen?:()=>void;onmessage?:(e:{data:string})=>void;constructor(){sockets.push(this);}send(raw:string){sent.push(JSON.parse(raw));}}
 const context=vm.createContext({crypto:webcrypto,URL,URLSearchParams,TextEncoder,AbortController,Date,Promise,setTimeout,clearTimeout,setInterval:()=>0,clearInterval(){},WebSocket:Socket,importScripts(){},BRIDGE:{url:'ws://127.0.0.1:23456/browser',token:'a'.repeat(64)},chrome:{action:{setBadgeText:async()=>{}},alarms:{get:async()=>true,onAlarm:event},runtime:{onInstalled:event,onStartup:event,onMessage:event}}});vm.runInContext(bundle.outputFiles[0]!.text,context);for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));const socket=sockets[0]!;socket.onopen!();sent.shift();socket.onmessage!({data:JSON.stringify({type:'ready'})});socket.onmessage!({data:JSON.stringify({type:'hotel-command',id:'3'.repeat(32),request:{source:'marriott',profile:'synthetic',action:'search-public-prices-v1',query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},scanLimit:40}})});for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));const reply=sent.shift();assert.equal(reply.type,'hotel-result');assert.equal(reply.result.status,'site-changed');assert.equal(reply.result.diagnostic,null);assert.equal(reply.cleanupComplete,true);assert.doesNotMatch(JSON.stringify(reply),/unsafe-private-location/);
});

test('startup connects despite offscreen failure and serializes overlapping creation',async()=>{
 const bundle=await build({entryPoints:['packages/browser-extension/src/hotel/worker.ts'],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});
 for(const fail of [false,true]){
  const callbacks:(()=>void)[]=[],event={addListener(){},removeListener(){}};
  let creates=0,sockets=0,release!:()=>void;
  const barrier=new Promise<void>(resolve=>{release=resolve;});
  class Socket {static OPEN=1;static CONNECTING=0;readyState=0;constructor(){sockets++;}}
  const context=vm.createContext({crypto:webcrypto,URL,URLSearchParams,TextEncoder,AbortController,Date,Promise,setTimeout,clearTimeout,setInterval:()=>0,clearInterval(){},WebSocket:Socket,importScripts(){},BRIDGE:{url:'ws://127.0.0.1:23456/browser',token:'a'.repeat(64)},chrome:{
   action:{setBadgeText:async()=>{}},alarms:{get:async()=>true,onAlarm:event},
   runtime:{id:'synthetic',getURL:(p:string)=>'chrome-extension://synthetic/'+p,getContexts:async()=>{await barrier;return [];},onInstalled:{addListener:(cb:()=>void)=>callbacks.push(cb)},onStartup:{addListener:(cb:()=>void)=>callbacks.push(cb)},onMessage:event},
   offscreen:{createDocument:async()=>{creates++;if(fail)throw Error('offscreen unavailable');}},
  }});
  vm.runInContext(bundle.outputFiles[0]!.text,context);
  callbacks.forEach(cb=>cb());
  for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sockets,1,'connection must not wait for offscreen creation');
  release();
  for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(creates,1,'concurrent activation shares context lookup and creation');
  assert.equal(sockets,1);
 }
});

test('released hotel handshake exposes exactly the supported account and price capabilities',()=>{
 assert.equal(hotelProtocolVersion,18);
 assert.equal(marriottPublicPriceVersion,35);
 const manifest=JSON.parse(fs.readFileSync(new URL('../manifest.hotel.json',import.meta.url),'utf8'));
 assert.equal(manifest.version,'0.3.0');
 assert.deepEqual(hotelCapabilities,['hotel-account-v9','hotel-prices-v3','hotel-hilton-recovery-v11']);
});
