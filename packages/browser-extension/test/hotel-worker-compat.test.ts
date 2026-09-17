import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {build} from 'esbuild';
import {hotelProtocolVersion,hotelCapabilities} from '../src/hotel/protocol.js';

// Exercise the actual bundled router without launching Chrome or reading a profile.
test('new hotel worker preserves v11 recovery and v1 discovery while negotiating discovery implementation revision 11',async()=>{
 const bundle=await build({entryPoints:['packages/browser-extension/src/hotel/worker.ts'],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});
 const sent:any[]=[],sockets:any[]=[],event={addListener(){},removeListener(){}};let tabsOpened=0;
 class Socket {
  static OPEN=1;static CONNECTING=0;readyState=1;onopen?:()=>void;onmessage?:(event:{data:string})=>void;
  constructor(){sockets.push(this);}send(raw:string){sent.push(JSON.parse(raw));}
 }
 const context=vm.createContext({crypto:webcrypto,URL,TextEncoder,AbortController,Date,Promise,setTimeout,clearTimeout,setInterval:()=>0,clearInterval(){},WebSocket:Socket,importScripts(){},
  BRIDGE:{url:'ws://127.0.0.1:23456/browser',token:'a'.repeat(64)},
  chrome:{permissions:{contains:async()=>false},tabs:{onCreated:event,query:async()=>[],create:async()=>{tabsOpened++;throw Error('Must not open');}},
   action:{setBadgeText:async()=>{}},alarms:{get:async()=>true,onAlarm:event},runtime:{onInstalled:event,onStartup:event,onMessage:event}}});
 vm.runInContext(bundle.outputFiles[0]!.text,context);
 const settle=async()=>{for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));};
 await settle();assert.equal(sockets.length,1);const socket=sockets[0];socket.onopen();
 assert.equal(hotelProtocolVersion,11);assert.deepEqual(hotelCapabilities,['hotel-account-v6','hotel-hilton-search-observation-v4','hotel-entry-discovery-v1','hotel-prices-v1','hotel-hilton-recovery-v1']);
 assert.deepEqual(sent.shift(),{type:'hello',token:'a'.repeat(64),version:11,capabilities:[...hotelCapabilities]});
 const receive=(value:unknown)=>socket.onmessage({data:JSON.stringify(value)});
 receive({type:'ready'});receive({type:'hotel-discovery-version',id:'b'.repeat(32)});
 assert.deepEqual(sent.shift(),{type:'hotel-discovery-version',id:'b'.repeat(32),version:11});
 receive({type:'hotel-marriott-destination-version',id:'f'.repeat(32)});
 assert.deepEqual(sent.shift(),{type:'hotel-marriott-destination-version',id:'f'.repeat(32),version:6});
 receive({type:'hotel-marriott-native-search-version',id:'6'.repeat(32)});
 assert.deepEqual(sent.shift(),{type:'hotel-marriott-native-search-version',id:'6'.repeat(32),version:4});
 receive({type:'hotel-marriott-static-cache-version',id:'9'.repeat(32)});
 assert.deepEqual(sent.shift(),{type:'hotel-marriott-static-cache-version',id:'9'.repeat(32),version:1});
 assert.equal(tabsOpened,0);
 const proof={salt:'c'.repeat(64),identityDigest:'d'.repeat(64)};
 const cases=[
  {source:'marriott',profile:'synthetic',action:'dev-marriott-native-search-v1',destination:'Miami',optionLabel:'MiamiFL, USA',tabId:321},
  {source:'marriott',profile:'synthetic',action:'dev-marriott-native-search-v1',destination:'Miami',optionLabel:'MiamiFL, USA'},
  {source:'marriott',profile:'synthetic',action:'dev-observe-marriott-destination-v1',destination:'Miami'},
  {source:'hilton',profile:'synthetic',action:'check',expected:proof},
  {source:'hilton',profile:'synthetic',action:'recover',expected:proof,credential:{username:'synthetic',password:'synthetic'},automaticTimeoutMs:60000},
  {source:'hyatt',profile:'synthetic',action:'dev-discover-hotel-entry-v1',step:'entry'},
  {source:'hyatt',profile:'synthetic',action:'dev-discover-hotel-entry-v2',step:'entry'},
  {source:'marriott',profile:'synthetic',action:'dev-discover-hotel-entry-v2',step:'existing-entry',tabId:321},
  {source:'hyatt',profile:'synthetic',action:'dev-read-hyatt-static-cache-v1'},
  {source:'marriott',profile:'synthetic',action:'dev-read-marriott-static-cache-v1'},
 ];
 for(const request of cases){
  receive({type:'hotel-command',id:'e'.repeat(32),request});await settle();
  const reply=sent.shift();assert.equal(reply?.type,'hotel-result',request.action);assert.equal(reply.cleanupComplete,true);
  if(request.action.startsWith('dev-')){assert.equal(reply.result.outcome,'permission-required');assert.equal(reply.result.kind,request.action==='dev-marriott-native-search-v1'?'hotel-marriott-native-search-v1':request.action==='dev-observe-marriott-destination-v1'?'hotel-marriott-destination-v1':request.action.startsWith('dev-read-')?'hotel-static-cache-v1':request.action.endsWith('v1')?'hotel-entry-evidence-v1':'hotel-entry-evidence-v2');}
  else assert.equal(reply.result.status,'permission-required');
  assert.equal(reply.result.inspection,request.step==='existing-entry'||request.action==='dev-marriott-native-search-v1'&&request.tabId!==undefined?'existing-tab':undefined);
 }
 for(const request of [{source:'marriott',profile:'synthetic',action:'dev-marriott-native-search-v1',destination:'Miami',optionLabel:'MiamiFL, USA',selector:'private'},{source:'hyatt',profile:'synthetic',action:'dev-read-marriott-static-cache-v1'},{source:'marriott',profile:'synthetic',action:'dev-read-marriott-static-cache-v1',url:'https://www.marriott.com/other.js'}]){receive({type:'hotel-command',id:'8'.repeat(32),request});await settle();}
 receive({type:'hotel-marriott-static-cache-version',id:'7'.repeat(32),url:'extra'});
 receive({type:'hotel-marriott-native-search-version',id:'7'.repeat(32),url:'extra'});

 assert.equal(tabsOpened,0);assert.equal(sent.length,0);
 // A native command owns the same worker-wide slot even before permissions
 // finish. The rejected second command cannot claim first-command cleanup.
 let release!:(value:boolean)=>void;
 (context as any).chrome.permissions.contains=()=>new Promise<boolean>(resolve=>{release=resolve;});
 const native={source:'marriott',profile:'synthetic',action:'dev-marriott-native-search-v1',destination:'Miami',optionLabel:'MiamiFL, USA'};
 receive({type:'hotel-command',id:'1'.repeat(32),request:native});await settle();
 receive({type:'hotel-command',id:'2'.repeat(32),request:native});await settle();
 const busy=sent.shift();assert.equal(busy.id,'2'.repeat(32));assert.equal(busy.result.kind,'hotel-marriott-native-search-v1');assert.equal(busy.result.outcome,'browser-required');assert.equal(busy.cleanupComplete,false);
 receive({type:'hotel-marriott-native-search-version',id:'3'.repeat(32)});assert.deepEqual(sent.shift(),{type:'hotel-marriott-native-search-version',id:'3'.repeat(32),version:4});
 receive({type:'hotel-cancel',id:'1'.repeat(32)});await settle();
 const stopped=sent.shift();assert.equal(stopped.id,'1'.repeat(32));assert.equal(stopped.result.outcome,'cancelled');assert.equal(stopped.cleanupComplete,true);release(false);await settle();
 assert.equal(tabsOpened,0);assert.equal(sent.length,0);

});
