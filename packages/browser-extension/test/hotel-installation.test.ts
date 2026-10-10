import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {build} from 'esbuild';
import {createInstallationReader,installationStorageKey,type InstallationStorage} from '../src/hotel/installation.js';
import {validInstallationProbe,installationAckMatches,installationReplyMatches} from '../src/hotel/installation-protocol.js';
import {hotelCapabilities,hotelProtocolVersion,ihgAccountVersion} from '../src/hotel/protocol.js';

test('installation storage is generated once, stable across worker readers and fails closed on corruption',async()=>{
 const values:Record<string,unknown>={};let writes=0;
 const storage:InstallationStorage={get:async key=>Object.hasOwn(values,key)?{[key]:values[key]}:{},set:async next=>{writes++;Object.assign(values,next);}};
 const read=createInstallationReader(storage,webcrypto as unknown as Crypto);
 const [first,concurrent]=await Promise.all([read(),read()]);
 assert.match(first,/^[a-f0-9]{64}$/);assert.equal(concurrent,first);assert.equal(writes,1);
 assert.equal(await createInstallationReader(storage,webcrypto as unknown as Crypto)(),first);
 values[installationStorageKey]='malformed';await assert.rejects(read());assert.equal(writes,1);
 values[installationStorageKey]='f'.repeat(64);assert.equal(await read(),'f'.repeat(64));
 delete values[installationStorageKey];assert.notEqual(await read(),first);assert.equal(writes,2);
});

test('installation probes and replies enforce exact shapes and bounded hexadecimal IDs',()=>{
 const id='a'.repeat(32),installationId='b'.repeat(64);
 assert.ok(validInstallationProbe({type:'hotel-installation',id}));
 for(const value of [{type:'hotel-installation',id:'x'.repeat(32)},{type:'hotel-installation',id,extra:true},null])assert.equal(validInstallationProbe(value),false);
 const ack={type:'hotel-installation-ack',id,version:2},reply={type:'hotel-installation',id,version:2,installationId};
 assert.ok(installationAckMatches(ack,id));
 for(const change of [{id:'c'.repeat(32)},{version:1},{extra:true}])assert.equal(installationAckMatches({...ack,...change},id),false);
 assert.ok(installationReplyMatches(reply,id));
 for(const change of [{id:'c'.repeat(32)},{version:1},{installationId:'B'.repeat(64)},{extra:true}])assert.equal(installationReplyMatches({...reply,...change},id),false);
});

test('bundled worker preserves exact v19 hello; installation and IHG probes do no provider or tab work',async()=>{
 const bundle=await build({entryPoints:['packages/browser-extension/src/hotel/worker.ts'],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});
 const sent:any[]=[],sockets:any[]=[],values:Record<string,unknown>={};let storageReads=0,storageWrites=0,providerCalls=0;
 const event={addListener(){},removeListener(){}};
 const forbidden=async()=>{providerCalls++;throw Error('unexpected provider access');};
 class Socket {
  static OPEN=1;static CONNECTING=0;readyState=1;onopen?:()=>void;onmessage?:(event:{data:string})=>void;
  constructor(){sockets.push(this);}send(raw:string){sent.push(JSON.parse(raw));}
 }
 const context=vm.createContext({structuredClone,crypto:webcrypto,URL,URLSearchParams,TextEncoder,AbortController,Date,Promise,setTimeout,clearTimeout,setInterval:()=>0,clearInterval(){},WebSocket:Socket,importScripts(){},
  BRIDGE:{url:'ws://127.0.0.1:23456/browser',token:'a'.repeat(64)},chrome:{
   storage:{local:{get:async(key:string)=>{storageReads++;return Object.hasOwn(values,key)?{[key]:values[key]}:{};},set:async(next:Record<string,unknown>)=>{storageWrites++;Object.assign(values,next);}}},
   permissions:{contains:forbidden},scripting:{executeScript:forbidden},tabs:{onCreated:event,query:forbidden,get:forbidden,create:forbidden,remove:forbidden,update:forbidden},
   action:{setBadgeText:async()=>{}},alarms:{get:async()=>true,onAlarm:event},runtime:{onInstalled:event,onStartup:event,onMessage:event}}});
 vm.runInContext(bundle.outputFiles[0]!.text,context);
 const settle=async()=>{for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));};
 await settle();const socket=sockets[0]!;socket.onopen!();
 assert.deepEqual(sent.shift(),{type:'hello',token:'a'.repeat(64),version:hotelProtocolVersion,capabilities:[...hotelCapabilities]});assert.equal(hotelProtocolVersion,19);
 const receive=(value:unknown)=>socket.onmessage!({data:JSON.stringify(value)});
 receive({type:'ready'});await settle();assert.equal(storageReads,0);assert.equal(providerCalls,0);
 for(const value of [{type:'hotel-installation',id:'bad'},{type:'hotel-installation',id:'a'.repeat(32),extra:true},{type:'hotel-ihg-account-version',id:'b'.repeat(31)}])receive(value);
 await settle();assert.equal(sent.length,0);assert.equal(storageReads,0);
 receive({type:'hotel-installation',id:'a'.repeat(32)});receive({type:'hotel-installation',id:'b'.repeat(32)});
 await settle();const [firstAck,secondAck,first,second]=sent.splice(0);assert.ok(installationAckMatches(firstAck,'a'.repeat(32)));assert.ok(installationAckMatches(secondAck,'b'.repeat(32)));assert.ok(installationReplyMatches(first,'a'.repeat(32)));assert.ok(installationReplyMatches(second,'b'.repeat(32)));
 assert.equal(first.installationId,second.installationId);assert.equal(storageWrites,1);
 receive({type:'hotel-ihg-account-version',id:'c'.repeat(32)});
 assert.deepEqual(sent.shift(),{type:'hotel-ihg-account-version',id:'c'.repeat(32),version:ihgAccountVersion});
 assert.equal(providerCalls,0);
});
