import {hyattRoomQuotesMatch} from '../src/hotel/hyatt-room-quotes-protocol.js';
import {hyattPublicPricesMatch} from '../src/hotel/hyatt-public-price-protocol.js';
import {ihgPriceResultMatchesRequest,ihgPriceVersion} from '../src/hotel/ihg-price-protocol.js';
import {emptyIhgPrepareResult,ihgPrepareVersion,validIhgPrepareResult} from '../src/hotel/ihg-prepare-protocol.js';
import {emptyHiltonPrepareResult,hiltonPrepareVersion,validHiltonPrepareResult} from '../src/hotel/hilton-prepare-protocol.js';
import {ihgActivationVersion,validIhgActivationResult} from '../src/hotel/ihg-activation-protocol.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {build} from 'esbuild';
import {hotelProtocolVersion,hotelCapabilities} from '../src/hotel/protocol.js';
import {marriottPublicPriceVersion} from '../src/hotel/marriott-public-price-protocol.js';

// Exercise the actual bundled router without launching Chrome or reading a profile.
test('new hotel worker preserves recovery and discovery routing while negotiating protocol v16',async()=>{
 const bundle=await build({entryPoints:['packages/browser-extension/src/hotel/worker.ts'],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});
 const sent:any[]=[],sockets:any[]=[],event={addListener(){},removeListener(){}};let tabsOpened=0;
 class Socket {
  static OPEN=1;static CONNECTING=0;readyState=1;onopen?:()=>void;onmessage?:(event:{data:string})=>void;
  constructor(){sockets.push(this);}send(raw:string){sent.push(JSON.parse(raw));}
 }
 const context=vm.createContext({crypto:webcrypto,URL,URLSearchParams,TextEncoder,AbortController,Date,Promise,setTimeout,clearTimeout,setInterval:()=>0,clearInterval(){},WebSocket:Socket,importScripts(){},
  BRIDGE:{url:'ws://127.0.0.1:23456/browser',token:'a'.repeat(64)},
  chrome:{permissions:{contains:async()=>false},tabs:{onCreated:event,query:async()=>[],create:async()=>{tabsOpened++;throw Error('Must not open');}},
   action:{setBadgeText:async()=>{}},alarms:{get:async()=>true,onAlarm:event},runtime:{onInstalled:event,onStartup:event,onMessage:event}}});
 vm.runInContext(bundle.outputFiles[0]!.text,context);
 const settle=async()=>{for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));};
 await settle();assert.equal(sockets.length,1);const socket=sockets[0];socket.onopen();
 assert.equal(hotelProtocolVersion,16);assert.deepEqual(hotelCapabilities,['hotel-account-v9','hotel-hilton-search-observation-v5','hotel-entry-discovery-v1','hotel-prices-v3','hotel-hilton-recovery-v11']);
 assert.deepEqual(sent.shift(),{type:'hello',token:'a'.repeat(64),version:16,capabilities:[...hotelCapabilities]});
 const receive=(value:unknown)=>socket.onmessage({data:JSON.stringify(value)});
 receive({type:'ready'});receive({type:'hotel-discovery-version',id:'b'.repeat(32)});
 assert.deepEqual(sent.shift(),{type:'hotel-discovery-version',id:'b'.repeat(32),version:14});
 receive({type:'hotel-marriott-destination-version',id:'f'.repeat(32)});
 assert.deepEqual(sent.shift(),{type:'hotel-marriott-destination-version',id:'f'.repeat(32),version:10});
 receive({type:'hotel-marriott-public-price-version',id:'5'.repeat(32)});assert.deepEqual(sent.shift(),{type:'hotel-marriott-public-price-version',id:'5'.repeat(32),version:marriottPublicPriceVersion});
 receive({type:'hotel-ihg-price-version',id:'8'.repeat(32)});assert.deepEqual(sent.shift(),{type:'hotel-ihg-price-version',id:'8'.repeat(32),version:ihgPriceVersion});
 receive({type:'hotel-hyatt-native-search-version',id:'7'.repeat(32)});assert.deepEqual(sent.shift(),{type:'hotel-hyatt-native-search-version',id:'7'.repeat(32),version:2});
 receive({type:'hotel-marriott-native-search-version',id:'6'.repeat(32)});
 assert.deepEqual(sent.shift(),{type:'hotel-marriott-native-search-version',id:'6'.repeat(32),version:6});
 receive({type:'hotel-marriott-static-cache-version',id:'9'.repeat(32)});
 assert.deepEqual(sent.shift(),{type:'hotel-marriott-static-cache-version',id:'9'.repeat(32),version:2});
 assert.equal(tabsOpened,0);
 receive({type:'hotel-hyatt-public-price-version',id:'a'.repeat(32)});assert.deepEqual(sent.shift(),{type:'hotel-hyatt-public-price-version',id:'a'.repeat(32),version:15});
 receive({type:'hotel-hyatt-room-quotes-version',id:'2'.repeat(32)});assert.deepEqual(sent.shift(),{type:'hotel-hyatt-room-quotes-version',id:'2'.repeat(32),version:18});
 receive({type:'hotel-hyatt-account-version',id:'3'.repeat(32)});assert.deepEqual(sent.shift(),{type:'hotel-hyatt-account-version',id:'3'.repeat(32),version:12});
 receive({type:'hotel-hyatt-recovery-version',id:'4'.repeat(32)});assert.deepEqual(sent.shift(),{type:'hotel-hyatt-recovery-version',id:'4'.repeat(32),version:6});
 receive({type:'hotel-hilton-recovery-version',id:'d'.repeat(32)});assert.deepEqual(sent.shift(),{type:'hotel-hilton-recovery-version',id:'d'.repeat(32),version:17});
 const proof={salt:'c'.repeat(64),identityDigest:'d'.repeat(64)};
 receive({type:'hotel-ihg-prepare-version',id:'6'.repeat(32)});assert.deepEqual(sent.shift(),{type:'hotel-ihg-prepare-version',id:'6'.repeat(32),version:ihgPrepareVersion});
 // Without site permission the prepare command stops before any tab work and never claims an action.
 const prepare={source:'ihg' as const,profile:'synthetic',action:'prepare-recovery-v1' as const,expected:proof,mode:'sign-out' as const};
 receive({type:'hotel-command',id:'e'.repeat(32),request:prepare});await settle();
 const prepareReply=sent.shift();assert.equal(prepareReply?.type,'hotel-result');assert.equal(prepareReply.result.status,'permission-required');assert.equal(prepareReply.result.action,'none');assert.ok(validIhgPrepareResult(prepareReply.result,prepare));assert.equal(prepareReply.cleanupComplete,true);assert.equal(tabsOpened,0);
 // The separate Hilton preparation capability (hello unchanged) and its command:
 // no site permission means no tab and no click.
 receive({type:'hotel-hilton-prepare-version',id:'d1'+'0'.repeat(30)});assert.deepEqual(sent.shift(),{type:'hotel-hilton-prepare-version',id:'d1'+'0'.repeat(30),version:hiltonPrepareVersion});
 const hiltonPrepare={source:'hilton' as const,profile:'synthetic',action:'hilton-prepare-recovery-v1' as const,expected:proof,mode:'sign-out' as const};
 receive({type:'hotel-command',id:'d2'+'0'.repeat(30),request:hiltonPrepare});await settle();
 const hiltonPrepareReply=sent.shift();assert.equal(hiltonPrepareReply?.type,'hotel-result');assert.deepEqual(hiltonPrepareReply.result,emptyHiltonPrepareResult('permission-required'));assert.ok(validHiltonPrepareResult(hiltonPrepareReply.result,hiltonPrepare));assert.equal(hiltonPrepareReply.cleanupComplete,true);assert.equal(tabsOpened,0);
 // The separate activation capability and command: no permission means no tab and no click.
 receive({type:'hotel-ihg-activation-version',id:'7'.repeat(32)});assert.deepEqual(sent.shift(),{type:'hotel-ihg-activation-version',id:'7'.repeat(32),version:ihgActivationVersion});
 const activation={source:'ihg' as const,profile:'synthetic',action:'activate-sign-in-v1' as const,expected:proof};
 receive({type:'hotel-command',id:'e'.repeat(32),request:activation});await settle();
 const activationReply=sent.shift();assert.equal(activationReply?.type,'hotel-result');assert.equal(activationReply.result.status,'permission-required');assert.equal(activationReply.result.action,'none');assert.ok(validIhgActivationResult(activationReply.result,activation));assert.equal(activationReply.cleanupComplete,true);assert.equal(tabsOpened,0);
 const formProbe={source:'marriott',profile:'synthetic',salt:'a'.repeat(64),action:'probe-form',automaticTimeoutMs:60000};
 receive({type:'hotel-command',id:'e'.repeat(32),request:formProbe});await settle();
 const formReply=sent.shift();assert.equal(formReply?.type,'hotel-result');assert.equal(formReply.result.status,'permission-required');assert.equal(formReply.cleanupComplete,true);assert.equal(tabsOpened,0);
 receive({type:'hotel-command',id:'e'.repeat(32),request:{...formProbe,credential:{username:'PRIVATE',password:'PRIVATE'}}});await settle();assert.equal(sent.length,0);
 // The actual bundled router dispatches the read-only IHG ownership inspection
 // (no storage in this sandbox) without tab work; extra keys are dropped silently.
 const ownership={source:'ihg',profile:'synthetic',action:'inspect-ownership',expected:proof};
 receive({type:'hotel-ihg-account-version',id:'1'.repeat(32)});assert.deepEqual(sent.shift(),{type:'hotel-ihg-account-version',id:'1'.repeat(32),version:15});
 receive({type:'hotel-command',id:'c'.repeat(32),request:ownership});await settle();
 const ownershipReply=sent.shift();assert.deepEqual({type:ownershipReply?.type,result:ownershipReply?.result,cleanupComplete:ownershipReply?.cleanupComplete},{type:'hotel-result',result:{status:'ownership',ownership:'storage-unavailable'},cleanupComplete:true});assert.equal(tabsOpened,0);
 // The recovery preflight target routes to recovery's opening path; without site
 // permission it stops before any tab with a finite outcome and no proof.
 receive({type:'hotel-command',id:'c'.repeat(32),request:{...ownership,target:'recovery-preflight'}});await settle();
 const preflightReply=sent.shift();assert.deepEqual({type:preflightReply?.type,result:preflightReply?.result,cleanupComplete:preflightReply?.cleanupComplete},{type:'hotel-result',result:{status:'preflight',outcome:'permission-required'},cleanupComplete:true});assert.equal(tabsOpened,0);
 for(const bad of [{...ownership,credential:{username:'PRIVATE',password:'PRIVATE'}},{...ownership,action:'inspect'},{...ownership,source:'hilton'},{...ownership,target:'recover'}]){receive({type:'hotel-command',id:'c'.repeat(32),request:bad});await settle();assert.equal(sent.length,0,JSON.stringify(bad));}
 const cases=[
  {source:'hyatt',profile:'synthetic',action:'manual-check',expected:proof},
  {source:'hyatt',profile:'synthetic',action:'manual-attach',salt:proof.salt},
  {source:'ihg',profile:'synthetic',action:'search-prices-v1',expected:proof,query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2,currency:'USD',payments:['cash']},scanLimit:1,name:null,brand:null},
  {source:'marriott',profile:'synthetic',action:'search-public-prices-v1',query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},scanLimit:40},
  {source:'hyatt',profile:'synthetic',action:'search-hyatt-public-prices-v1',query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},scanLimit:40},
  {source:'hyatt',profile:'synthetic',action:'search-hyatt-public-prices-v1',query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2,payment:'points'},scanLimit:40},
  {source:'hyatt',profile:'synthetic',action:'search-hyatt-public-prices-v1',query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},scanLimit:40,tabId:321},
  {source:'marriott',profile:'synthetic',action:'search-public-prices-direct-v1',query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},scanLimit:40},
  {source:'marriott',profile:'synthetic',action:'dev-marriott-native-search-v1',destination:'Miami',optionLabel:'MiamiFL, USA',tabId:321},
  {source:'marriott',profile:'synthetic',action:'dev-marriott-native-search-v1',destination:'Miami',optionLabel:'MiamiFL, USA'},
  {source:'marriott',profile:'synthetic',action:'dev-observe-marriott-destination-v1',destination:'Miami'},
  {source:'hilton',profile:'synthetic',action:'check',expected:proof},
  {source:'hilton',profile:'synthetic',action:'recover',expected:proof,credential:{username:'synthetic',password:'synthetic'},automaticTimeoutMs:60000},
  {source:'hyatt',profile:'synthetic',action:'check',expected:proof},
  {source:'hyatt',profile:'synthetic',action:'attach',salt:'a'.repeat(64)},
  {source:'hyatt',profile:'synthetic',action:'recover',expected:proof,credential:{username:'synthetic',lastName:'Guest',password:'synthetic'},automaticTimeoutMs:60000},
  {source:'hyatt',profile:'synthetic',action:'dev-discover-hotel-entry-v1',step:'entry'},
  {source:'hyatt',profile:'synthetic',action:'dev-discover-hotel-entry-v2',step:'entry'},
  {source:'hyatt',profile:'synthetic',action:'dev-hyatt-native-search-v1',destination:'Miami, FL, USA',tabId:321},
  {source:'marriott',profile:'synthetic',action:'dev-discover-hotel-entry-v2',step:'existing-entry',tabId:321},
  {source:'hyatt',profile:'synthetic',action:'dev-discover-hotel-entry-v2',step:'existing-entry',tabId:321},
  {source:'hyatt',profile:'synthetic',action:'dev-read-hyatt-static-cache-v3'},
  {source:'marriott',profile:'synthetic',action:'dev-read-marriott-static-cache-v1'},
  {source:'hyatt',profile:'synthetic',action:'search-hyatt-room-quotes-v1',query:{spiritCode:'abcde',checkIn:'2027-02-02',checkOut:'2027-02-05',adults:2,payments:['cash','points']}},
 ];
 for(const request of cases){
  receive({type:'hotel-command',id:'e'.repeat(32),request});await settle();
  const reply=sent.shift();assert.equal(reply?.type,'hotel-result',request.action);assert.equal(reply.cleanupComplete,true);
  if(request.action.startsWith('dev-')){assert.equal(reply.result.outcome,'permission-required');assert.equal(reply.result.kind,request.action==='dev-hyatt-native-search-v1'?'hotel-hyatt-native-search-v1':request.action==='dev-marriott-native-search-v1'?'hotel-marriott-native-search-v1':request.action==='dev-observe-marriott-destination-v1'?'hotel-marriott-destination-v1':request.action.startsWith('dev-read-')?'hotel-static-cache-v1':request.action.endsWith('v1')?'hotel-entry-evidence-v1':'hotel-entry-evidence-v2');}
  else{assert.equal(reply.result.status,'permission-required');if(request.action.startsWith('search-public-prices')){assert.equal(reply.result.kind,request.action==='search-public-prices-direct-v1'?'marriott-public-prices-direct-v1':'marriott-public-prices-v1');assert.equal(reply.result.page,null);assert.equal(reply.result.diagnostic.stage,'initialize');}}
  if(request.action==='dev-hyatt-native-search-v1')assert.equal(reply.result.diagnostic.settlingState,null);
  if(request.action==='search-hyatt-room-quotes-v1'){assert.equal(reply.result.kind,'hyatt-room-quotes-v1');assert.equal(reply.result.page,null);assert.ok(hyattRoomQuotesMatch(reply.result,request as any));continue;}
  if(request.action==='search-prices-v1'){assert.equal(reply.result.kind,'hotel-ihg-prices-v1');assert.ok(ihgPriceResultMatchesRequest(reply.result,request as any));continue;}
  if(request.action==='search-hyatt-public-prices-v1'){assert.equal(reply.result.kind,'hyatt-public-prices-v1');assert.equal(reply.result.inspection,request.tabId===undefined?'owned-tab':'existing-tab');assert.equal(reply.result.page,null);assert.ok(hyattPublicPricesMatch(reply.result,request as any));if((request as any).query.payment==='points')assert.equal(reply.result.initialData,null);continue;}
  assert.equal(reply.result.inspection,request.step==='existing-entry'||request.action==='dev-hyatt-native-search-v1'||request.action==='dev-marriott-native-search-v1'&&request.tabId!==undefined?'existing-tab':undefined);
 }
 for(const request of [{source:'hyatt',profile:'synthetic',action:'dev-hyatt-native-search-v1',destination:'Miami, FL, USA',tabId:0},{source:'hyatt',profile:'synthetic',action:'dev-hyatt-native-search-v1',destination:'Miami, FL, USA',tabId:321,url:'https://www.hyatt.com/'},{source:'marriott',profile:'synthetic',action:'dev-marriott-native-search-v1',destination:'Miami',optionLabel:'MiamiFL, USA',selector:'private'},{source:'hyatt',profile:'synthetic',action:'dev-read-marriott-static-cache-v1'},{source:'marriott',profile:'synthetic',action:'dev-read-marriott-static-cache-v1',url:'https://www.marriott.com/other.js'}]){receive({type:'hotel-command',id:'8'.repeat(32),request});await settle();}
 receive({type:'hotel-marriott-static-cache-version',id:'7'.repeat(32),url:'extra'});
 receive({type:'hotel-marriott-native-search-version',id:'7'.repeat(32),url:'extra'});
 receive({type:'hotel-hyatt-account-version',id:'7'.repeat(32),url:'extra'});
 receive({type:'hotel-hyatt-recovery-version',id:'7'.repeat(32),url:'extra'});

 assert.equal(tabsOpened,0);assert.equal(sent.length,0);
 // A native command owns the same worker-wide slot even before permissions
 // finish. The rejected second command cannot claim first-command cleanup.
 let release!:(value:boolean)=>void;
 (context as any).chrome.permissions.contains=()=>new Promise<boolean>(resolve=>{release=resolve;});
 const native={source:'marriott',profile:'synthetic',action:'dev-marriott-native-search-v1',destination:'Miami',optionLabel:'MiamiFL, USA'};
 receive({type:'hotel-command',id:'1'.repeat(32),request:native});await settle();
 const pointsRequest=cases.find(request=>(request as any).query?.payment==='points')!;
 receive({type:'hotel-command',id:'3'.repeat(32),request:pointsRequest});await settle();
 const pointsBusy=sent.shift();assert.equal(pointsBusy.result.status,'browser-required');assert.equal(pointsBusy.cleanupComplete,false);assert.equal(pointsBusy.result.initialData,null);assert.ok(hyattPublicPricesMatch(pointsBusy.result,pointsRequest as any));

 const ihgRequest=cases.find(request=>request.action==='search-prices-v1')!;
 receive({type:'hotel-command',id:'8'.repeat(32),request:ihgRequest});await settle();const ihgBusy=sent.shift();assert.equal(ihgBusy.result.kind,'hotel-ihg-prices-v1');assert.equal(ihgBusy.result.status,'browser-required');assert.equal(ihgBusy.cleanupComplete,false);assert.ok(ihgPriceResultMatchesRequest(ihgBusy.result,ihgRequest as any));
 // A rejected busy command never ran, so it never claims a sign-out action.
 receive({type:'hotel-command',id:'9'.repeat(32),request:prepare});await settle();const prepareBusy=sent.shift();assert.deepEqual(prepareBusy.result,emptyIhgPrepareResult('browser-required'));assert.equal(prepareBusy.cleanupComplete,false);assert.ok(validIhgPrepareResult(prepareBusy.result,prepare));
 receive({type:'hotel-command',id:'d3'+'0'.repeat(30),request:hiltonPrepare});await settle();const hiltonPrepareBusy=sent.shift();assert.deepEqual(hiltonPrepareBusy.result,emptyHiltonPrepareResult('browser-required'));assert.equal(hiltonPrepareBusy.cleanupComplete,false);assert.ok(validHiltonPrepareResult(hiltonPrepareBusy.result,hiltonPrepare));
 const marriottPriceRequest=cases.find(request=>request.action==='search-public-prices-v1')!;
 receive({type:'hotel-command',id:'4'.repeat(32),request:marriottPriceRequest});await settle();const priceBusy=sent.shift();assert.equal(priceBusy.result.kind,'marriott-public-prices-v1');assert.equal(priceBusy.result.status,'browser-required');assert.equal(priceBusy.cleanupComplete,false);
 receive({type:'hotel-command',id:'2'.repeat(32),request:native});await settle();
 const busy=sent.shift();assert.equal(busy.id,'2'.repeat(32));assert.equal(busy.result.kind,'hotel-marriott-native-search-v1');assert.equal(busy.result.outcome,'browser-required');assert.equal(busy.cleanupComplete,false);
 receive({type:'hotel-marriott-native-search-version',id:'3'.repeat(32)});assert.deepEqual(sent.shift(),{type:'hotel-marriott-native-search-version',id:'3'.repeat(32),version:6});
 receive({type:'hotel-cancel',id:'1'.repeat(32)});await settle();
 const stopped=sent.shift();assert.equal(stopped.id,'1'.repeat(32));assert.equal(stopped.result.outcome,'cancelled');assert.equal(stopped.cleanupComplete,true);release(false);await settle();
 assert.equal(tabsOpened,0);assert.equal(sent.length,0);

});

test('r4 actual bundled worker discards invalid public flow diagnostics in its match-failure replacement',async()=>{
 const bundle=await build({entryPoints:['packages/browser-extension/src/hotel/worker.ts'],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent',plugins:[{name:'invalid-public-flow',setup(builder){builder.onLoad({filter:/marriott-public-price-flow\.ts$/},()=>({contents:`export async function performMarriottPublicPriceSearch(r){return {cleanupComplete:true,result:{kind:'marriott-public-prices-v1',source:r.source,profile:r.profile,query:r.query,status:'timeout',resolvedDestination:null,choices:[],page:null,diagnostic:{stage:'unsafe-private-location',elapsedMs:1,stageElapsedMs:1}}}}`,loader:'ts'}));}}]});
 const sent:any[]=[],sockets:any[]=[],event={addListener(){},removeListener(){}};
 class Socket{static OPEN=1;readyState=1;onopen?:()=>void;onmessage?:(e:{data:string})=>void;constructor(){sockets.push(this);}send(raw:string){sent.push(JSON.parse(raw));}}
 const context=vm.createContext({crypto:webcrypto,URL,URLSearchParams,TextEncoder,AbortController,Date,Promise,setTimeout,clearTimeout,setInterval:()=>0,clearInterval(){},WebSocket:Socket,importScripts(){},BRIDGE:{url:'ws://127.0.0.1:23456/browser',token:'a'.repeat(64)},chrome:{action:{setBadgeText:async()=>{}},alarms:{get:async()=>true,onAlarm:event},runtime:{onInstalled:event,onStartup:event,onMessage:event}}});vm.runInContext(bundle.outputFiles[0]!.text,context);for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));const socket=sockets[0]!;socket.onopen!();sent.shift();socket.onmessage!({data:JSON.stringify({type:'ready'})});socket.onmessage!({data:JSON.stringify({type:'hotel-command',id:'3'.repeat(32),request:{source:'marriott',profile:'synthetic',action:'search-public-prices-v1',query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},scanLimit:40}})});for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));const reply=sent.shift();assert.equal(reply.type,'hotel-result');assert.equal(reply.result.status,'site-changed');assert.equal(reply.result.diagnostic,null);assert.equal(reply.cleanupComplete,true);assert.doesNotMatch(JSON.stringify(reply),/unsafe-private-location/);
});


test('bundled room router replaces invalid results without contradicting cleanup acknowledgement',async()=>{
 for(const cleanup of [true,false]){
  const bundle=await build({entryPoints:['packages/browser-extension/src/hotel/worker.ts'],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent',plugins:[{name:'invalid-room-flow',setup(builder){builder.onLoad({filter:/hyatt-room-quotes-flow\.ts$/},()=>({contents:`export async function performHyattRoomQuotes(r){return {cleanupComplete:${cleanup},result:{PRIVATE:'must never leave'}}}`,loader:'ts'}));}}]});
  const sent:any[]=[],sockets:any[]=[],event={addListener(){},removeListener(){}};
  class Socket{static OPEN=1;readyState=1;onopen?:()=>void;onmessage?:(e:{data:string})=>void;constructor(){sockets.push(this);}send(raw:string){sent.push(JSON.parse(raw));}}
  const context=vm.createContext({crypto:webcrypto,URL,URLSearchParams,TextEncoder,AbortController,Date,Promise,setTimeout,clearTimeout,setInterval:()=>0,clearInterval(){},WebSocket:Socket,importScripts(){},BRIDGE:{url:'ws://127.0.0.1:23456/browser',token:'a'.repeat(64)},chrome:{action:{setBadgeText:async()=>{}},alarms:{get:async()=>true,onAlarm:event},runtime:{onInstalled:event,onStartup:event,onMessage:event}}});
  vm.runInContext(bundle.outputFiles[0]!.text,context);for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));const socket=sockets[0]!;socket.onopen!();sent.shift();socket.onmessage!({data:JSON.stringify({type:'ready'})});
  const request={source:'hyatt',profile:'synthetic',action:'search-hyatt-room-quotes-v1',query:{spiritCode:'abcde',checkIn:'2027-02-02',checkOut:'2027-02-05',adults:2,payments:['cash']}} as const;
  socket.onmessage!({data:JSON.stringify({type:'hotel-command',id:'3'.repeat(32),request})});for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));
  const reply=sent.shift();assert.equal(reply.type,'hotel-result');assert.equal(reply.result.status,cleanup?'site-changed':'cleanup-failed');assert.equal(reply.result.page,null);assert.equal(reply.cleanupComplete,cleanup);assert.equal(reply.result.cleanupComplete,cleanup);assert.ok(hyattRoomQuotesMatch(reply.result,request as any));assert.doesNotMatch(JSON.stringify(reply),/PRIVATE/);
 }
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
