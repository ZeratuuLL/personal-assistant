import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import net from 'node:net';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {build} from 'esbuild';
import {WebSocket} from 'ws';
import {createHotelHost,HotelHostError} from '../src/hotel/host.js';
import {hotelCapabilities,hotelProtocolVersion} from '../src/hotel/protocol.js';
import {hyattBootstrapVersion,type HyattBootstrapRequest} from '../src/hotel/hyatt-bootstrap-protocol.js';

const token='a'.repeat(64),extensionId='a'.repeat(32),origin=`chrome-extension://${extensionId}`;
const bootstrapRequest=():HyattBootstrapRequest=>({source:'hyatt',profile:'synthetic',action:'bootstrap',credential:{username:'member',lastName:'Guest',password:'secret'},automaticTimeoutMs:60000});
const signal=()=>new AbortController().signal;
async function unusedPort(){const server=net.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const address=server.address();assert.ok(address&&typeof address!=='string');await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));return address.port;}
async function message(client:WebSocket){const [raw]=await once(client,'message',{signal:AbortSignal.timeout(5000)});return JSON.parse(raw.toString()) as Record<string,any>;}
// No frame (in particular no hotel-command) arrives within the window.
async function silent(client:WebSocket,ms=300){const frames:unknown[]=[],collect=(raw:Buffer)=>frames.push(JSON.parse(raw.toString()));client.on('message',collect);await new Promise(resolve=>setTimeout(resolve,ms));client.off('message',collect);assert.deepEqual(frames,[]);}
function send(client:WebSocket,value:unknown){client.send(JSON.stringify(value));}
function rejected(promise:Promise<unknown>,reason:HotelHostError['reason']){return assert.rejects(promise,error=>error instanceof HotelHostError&&error.reason===reason);}
async function fixture(t:TestContext){const port=await unusedPort(),host=await createHotelHost({port,token,extensionId});const client=new WebSocket(`ws://127.0.0.1:${port}/browser`,{origin});client.on('error',()=>{});await once(client,'open');const ready=message(client);send(client,{type:'hello',token,version:hotelProtocolVersion,capabilities:hotelCapabilities});assert.deepEqual(await ready,{type:'ready'});t.after(async()=>{client.terminate();await host.close();});return {host,client};}

test('production host exposes the Hyatt bootstrap capability methods',async t=>{
 const {host}=await fixture(t);assert.equal(typeof host.prepareHyattBootstrap,'function');assert.equal(typeof host.bootstrapHyatt,'function');
});

test('Hyatt bootstrap preparation is a credential-free probe that sends no command',async t=>{
 const {host,client}=await fixture(t),incoming=message(client),ready=host.prepareHyattBootstrap!(signal());
 const probe=await incoming;assert.deepEqual(Object.keys(probe).sort(),['id','type']);assert.equal(probe.type,'hotel-hyatt-bootstrap-version');assert.match(probe.id,/^[a-f0-9]{32}$/);
 send(client,{type:probe.type,id:probe.id,version:hyattBootstrapVersion});await ready;await silent(client);
});

test('old or stale extensions are refused by the bootstrap probe before any command',async t=>{
 await t.test('stale version',async child=>{const {host,client}=await fixture(child),incoming=message(client),ready=host.prepareHyattBootstrap!(signal());void ready.catch(()=>{});const probe=await incoming;send(client,{type:probe.type,id:probe.id,version:hyattBootstrapVersion+1});await rejected(ready,'update-required');await silent(client);});
 await t.test('unknown probe ignored by an old extension',async child=>{const {host,client}=await fixture(child),incoming=message(client),ready=host.prepareHyattBootstrap!(signal());void ready.catch(()=>{});assert.equal((await incoming).type,'hotel-hyatt-bootstrap-version');await rejected(ready,'update-required');await silent(client);});
 await t.test('bootstrap command against a stale extension clears the caller credential',async child=>{
  const {host,client}=await fixture(child),request=bootstrapRequest(),incoming=message(client),answer=host.bootstrapHyatt!(request,signal());void answer.catch(()=>{});
  const probe=await incoming;assert.equal(probe.type,'hotel-hyatt-bootstrap-version');send(client,{type:probe.type,id:probe.id,version:hyattBootstrapVersion+1});
  await rejected(answer,'update-required');await silent(client);assert.deepEqual(request.credential,{username:'',lastName:'',password:''});
 });
});

test('Hyatt bootstrap command round trip carries the request once and clears the caller credential',async t=>{
 const {host,client}=await fixture(t),request=bootstrapRequest(),incoming=message(client),answer=host.bootstrapHyatt!(request,signal());void answer.catch(()=>{});
 const probe=await incoming,next=message(client);send(client,{type:probe.type,id:probe.id,version:hyattBootstrapVersion});const command=await next;
 assert.equal(command.type,'hotel-command');assert.deepEqual(command.request,{...bootstrapRequest()});
 send(client,{type:'hotel-result',id:command.id,source:'hyatt',profile:'synthetic',result:{status:'submitted'},cleanupComplete:true});
 assert.deepEqual(await answer,{status:'submitted'});assert.deepEqual(request.credential,{username:'',lastName:'',password:''});
});

test('Hyatt bootstrap rejects invalid results, incomplete cleanup and a dropped extension',async t=>{
 const start=async(child:TestContext)=>{const {host,client}=await fixture(child),request=bootstrapRequest(),incoming=message(client),answer=host.bootstrapHyatt!(request,signal());void answer.catch(()=>{});const probe=await incoming,next=message(client);send(client,{type:probe.type,id:probe.id,version:hyattBootstrapVersion});return {client,request,answer,command:await next};};
 await t.test('unexpected result field',async child=>{const {client,request,answer,command}=await start(child);send(client,{type:'hotel-result',id:command.id,source:'hyatt',profile:'synthetic',result:{status:'submitted',identity:'x'},cleanupComplete:true});await rejected(answer,'invalid-response');assert.equal(request.credential.password,'');});
 await t.test('other profile',async child=>{const {client,answer,command}=await start(child);send(client,{type:'hotel-result',id:command.id,source:'hyatt',profile:'other',result:{status:'submitted'},cleanupComplete:true});await rejected(answer,'invalid-response');});
 await t.test('cleanup incomplete',async child=>{const {client,answer,command}=await start(child);send(client,{type:'hotel-result',id:command.id,source:'hyatt',profile:'synthetic',result:{status:'submitted'},cleanupComplete:false});await rejected(answer,'cleanup-failed');});
 // After delivery, a dropped connection is an uncertain dispatch, never a refusal.
 await t.test('connection dropped after command',async child=>{const {client,request,answer}=await start(child);client.terminate();await rejected(answer,'cleanup-failed');assert.equal(request.credential.password,'');});
});

test('Hyatt form probe negotiates v2, sends no credential and accepts only value-free shape results',async t=>{
 const field=(type:string)=>({labelExact:'one',labelPrefix:'one',ariaExact:'none',autocomplete:'none',control:'nested',type,matchedBy:'label-exact'});
 const shape={trusted:true,notice:'none',username:field('text'),lastName:field('text'),password:field('password'),passwordInputs:'one',
  submit:{typeAttr:'one',effective:'one',textExact:'one',ariaExact:'none',matched:'one',disabled:true},passwordInForm:true,sameForm:true,fieldsDisabled:false,ready:false};
 const request={source:'hyatt' as const,profile:'synthetic',action:'probe-form' as const,automaticTimeoutMs:60000};
 const {host,client}=await fixture(t),incoming=message(client),answer=host.probeHyattForm!(request,signal());void answer.catch(()=>{});
 const versionProbe=await incoming,next=message(client);assert.equal(versionProbe.type,'hotel-hyatt-bootstrap-version');send(client,{type:versionProbe.type,id:versionProbe.id,version:hyattBootstrapVersion});
 const command=await next;assert.deepEqual(command.request,request);assert.equal(Object.hasOwn(command.request,'credential'),false);
 send(client,{type:'hotel-result',id:command.id,source:'hyatt',profile:'synthetic',result:{status:'form-unrecognized',shape},cleanupComplete:true});
 assert.deepEqual(await answer,{status:'form-unrecognized',shape});
 await t.test('a result with page text is rejected',async child=>{
  const {host,client}=await fixture(child),incoming=message(client),answer=host.probeHyattForm!(request,signal());void answer.catch(()=>{});
  const versionProbe=await incoming,next=message(client);send(client,{type:versionProbe.type,id:versionProbe.id,version:hyattBootstrapVersion});const command=await next;
  send(client,{type:'hotel-result',id:command.id,source:'hyatt',profile:'synthetic',result:{status:'form-ready',shape:{...shape,label:'Password'}},cleanupComplete:true});
  await rejected(answer,'invalid-response');
 });
 await t.test('an arbitrary stage is rejected, never echoed',async child=>{
  const {host,client}=await fixture(child),incoming=message(client),answer=host.probeHyattForm!(request,signal());void answer.catch(()=>{});
  const versionProbe=await incoming,next=message(client);send(client,{type:versionProbe.type,id:versionProbe.id,version:hyattBootstrapVersion});const command=await next;
  send(client,{type:'hotel-result',id:command.id,source:'hyatt',profile:'synthetic',result:{status:'unknown-page',phase:'form',stage:'member-12345'},cleanupComplete:true});
  await assert.rejects(answer,error=>error instanceof HotelHostError&&error.reason==='invalid-response'&&!JSON.stringify(error).includes('member-12345'));
 });
 await t.test('a v1 extension gets no probe command',async child=>{
  const {host,client}=await fixture(child),incoming=message(client),answer=host.probeHyattForm!(request,signal());void answer.catch(()=>{});
  const versionProbe=await incoming;send(client,{type:versionProbe.type,id:versionProbe.id,version:1});await rejected(answer,'update-required');await silent(client);
 });
});

test('bundled extension router answers the bootstrap probe and routes only valid bootstrap commands',async()=>{
 const received:any[]=[];
 const bundle=await build({entryPoints:['packages/browser-extension/src/hotel/worker.ts'],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent',plugins:[{name:'synthetic-bootstrap-flow',setup(builder){builder.onLoad({filter:/hyatt-bootstrap-flow\.ts$/},()=>({contents:`export async function performHyattBootstrap(r){globalThis.received.push(r);return globalThis.answer(r);}export async function performHyattFormProbe(r){globalThis.received.push(r);return globalThis.answer(r);}`,loader:'ts'}));}}]});
 const sent:any[]=[],sockets:any[]=[],event={addListener(){},removeListener(){}};
 class Socket{static OPEN=1;static CONNECTING=0;readyState=1;onopen?:()=>void;onmessage?:(e:{data:string})=>void;constructor(){sockets.push(this);}send(raw:string){sent.push(JSON.parse(raw));}}
 let answer=(_request:unknown):unknown=>({result:{status:'submitted'},cleanupComplete:true});
 const context=vm.createContext({crypto:webcrypto,URL,URLSearchParams,TextEncoder,AbortController,Date,Promise,setTimeout,clearTimeout,setInterval:()=>0,clearInterval(){},WebSocket:Socket,importScripts(){},received,answer:(request:unknown)=>answer(request),
  BRIDGE:{url:'ws://127.0.0.1:23456/browser',token:'a'.repeat(64)},chrome:{action:{setBadgeText:async()=>{}},alarms:{get:async()=>true,onAlarm:event},runtime:{onInstalled:event,onStartup:event,onMessage:event}}});
 vm.runInContext(bundle.outputFiles[0]!.text,context);
 const settle=async()=>{for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));};
 await settle();const socket=sockets[0]!;socket.onopen!();sent.shift();const receive=(value:unknown)=>socket.onmessage!({data:JSON.stringify(value)});receive({type:'ready'});
 receive({type:'hotel-hyatt-bootstrap-version',id:'1'.repeat(32)});assert.deepEqual(sent.shift(),{type:'hotel-hyatt-bootstrap-version',id:'1'.repeat(32),version:hyattBootstrapVersion});
 receive({type:'hotel-hyatt-bootstrap-version',id:'2'.repeat(32),extra:true});assert.equal(sent.length,0);

 receive({type:'hotel-command',id:'3'.repeat(32),request:bootstrapRequest()});await settle();
 assert.equal(received.length,1);assert.deepEqual(sent.shift(),{type:'hotel-result',id:'3'.repeat(32),source:'hyatt',profile:'synthetic',result:{status:'submitted'},cleanupComplete:true});
 // The flow's request lives in the vm realm; compare its own fields, not prototypes.
 const cleared=received[0].credential;assert.deepEqual([cleared.username,cleared.lastName,cleared.password],['','','']);

 // A flow result outside the bootstrap contract is replaced, never forwarded.
 answer=()=>({result:{status:'submitted',identity:'PRIVATE'},cleanupComplete:true});
 receive({type:'hotel-command',id:'4'.repeat(32),request:bootstrapRequest()});await settle();
 const replaced=sent.shift();assert.deepEqual(replaced.result,{status:'site-changed'});assert.doesNotMatch(JSON.stringify(replaced),/PRIVATE/);

 // Malformed bootstrap commands never reach the flow.
 receive({type:'hotel-command',id:'5'.repeat(32),request:{...bootstrapRequest(),automaticTimeoutMs:999}});await settle();
 assert.equal(received.length,2);assert.equal(sent.length,0);
});
