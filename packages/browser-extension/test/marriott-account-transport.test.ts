import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {webcrypto} from 'node:crypto';
import net from 'node:net';
import vm from 'node:vm';
import {WebSocket} from 'ws';
import {build} from 'esbuild';
import {createHotelHost,HotelHostError} from '../src/hotel/host.js';
import {hotelCapabilities,hotelProtocolVersion} from '../src/hotel/protocol.js';
import {marriottAccountProofAction,marriottAccountProofVersion,type MarriottAccountProofRequest,type MarriottAccountProofResult} from '../src/hotel/marriott-account-protocol.js';

const token='a'.repeat(64),extensionId='a'.repeat(32),origin=`chrome-extension://${extensionId}`;
const request:MarriottAccountProofRequest={source:'marriott',profile:'synthetic',action:marriottAccountProofAction,salt:'b'.repeat(64)};
const result:MarriottAccountProofResult={kind:'marriott-account-proof-v1',source:'marriott',profile:'synthetic',outcome:'authenticated',stage:'complete',elapsedMs:3000,settleObservation:'exact-ready',proof:{salt:request.salt,identityDigest:'c'.repeat(64)},cleanupComplete:true,branch:null,unavailable:null};
const signal=()=>new AbortController().signal;
async function unusedPort(){const server=net.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const address=server.address();assert.ok(address&&typeof address!=='string');await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));return address.port;}
async function message(client:WebSocket){const [raw]=await once(client,'message',{signal:AbortSignal.timeout(2000)});return JSON.parse(raw.toString()) as Record<string,unknown>;}
function send(client:WebSocket,value:unknown){client.send(JSON.stringify(value));}
function rejected(promise:Promise<unknown>,reason:HotelHostError['reason']){return assert.rejects(promise,error=>error instanceof HotelHostError&&error.reason===reason);}
async function fixture(t:TestContext){const port=await unusedPort(),host=await createHotelHost({port,token,extensionId});const client=new WebSocket(`ws://127.0.0.1:${port}/browser`,{origin});client.on('error',()=>{});await once(client,'open');const ready=message(client);send(client,{type:'hello',token,version:hotelProtocolVersion,capabilities:hotelCapabilities});assert.deepEqual(await ready,{type:'ready'});t.after(async()=>{client.terminate();await host.close();});return {host,client};}

test('Marriott account proof uses a fresh version challenge and one exact command',async t=>{
 const {host,client}=await fixture(t),incoming=message(client),answer=host.marriottAccountProof!(request,signal());void answer.catch(()=>{});
 const probe=await incoming;assert.equal(probe.type,'hotel-marriott-account-proof-version');assert.match(String(probe.id),/^[a-f0-9]{32}$/);
 const next=message(client);send(client,{...probe,version:marriottAccountProofVersion});const command=await next;assert.equal(command.type,'hotel-command');
 // The unchanged caller request plus a budget from the default 70s timeout.
 const {budgetMs,...rest}=command.request as Record<string,unknown>;assert.deepEqual(rest,request);assert.ok(Number.isSafeInteger(budgetMs)&&Number(budgetMs)<=68500&&Number(budgetMs)>=68000,String(budgetMs));
 send(client,{type:'hotel-result',id:command.id,source:'marriott',profile:'synthetic',result,cleanupComplete:true});assert.deepEqual(await answer,result);
});

// The budget is derived from the caller timeout actually left after version
// negotiation, minus 1500ms, clamped to 68500; too little is refused undispatched.
test('Marriott proof budget follows the actual remaining caller timeout after negotiation',async t=>{
 for(const [timeout,delay,expected] of [[22000,0,20500],[22000,1000,19500],[90000,0,68500],[18000,1600,'refused'],[16000,0,'refused']] as const)await t.test(`${timeout}ms after ${delay}ms`,async child=>{
  const {host,client}=await fixture(child),incoming=message(client),answer=host.marriottAccountProof!(request,signal(),timeout);void answer.catch(()=>{});const probe=await incoming;
  if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
  const next=message(client);void next.catch(()=>{});send(client,{...probe,version:marriottAccountProofVersion});
  if(expected==='refused'){await rejected(answer,'timeout');await assert.rejects(next,'no command is dispatched');return;}
  const command=await next,budget=Number((command.request as Record<string,unknown>).budgetMs);
  assert.ok(budget<=expected&&budget>=expected-250,`${budget} vs ${expected}`);
  send(client,{type:'hotel-result',id:command.id,source:'marriott',profile:'synthetic',result,cleanupComplete:true});assert.deepEqual(await answer,result);
 });
});

test('Marriott account proof rejects stale negotiation, mismatched result and oversized frame',async t=>{
 for(const scenario of ['version','salt','cleanup','frame'] as const)await t.test(scenario,async child=>{
  const {host,client}=await fixture(child),incoming=message(client),answer=host.marriottAccountProof!(request,signal());void answer.catch(()=>{});const probe=await incoming;
  if(scenario==='version'){send(client,{...probe,version:marriottAccountProofVersion+1});await rejected(answer,'update-required');return;}
  const next=message(client);send(client,{...probe,version:marriottAccountProofVersion});const command=await next;
  if(scenario==='frame'){send(client,{type:'hotel-result',id:command.id,source:'marriott',profile:'synthetic',result,cleanupComplete:true,padding:'x'.repeat(13000)});await rejected(answer,'invalid-response');return;}
  const changed=scenario==='salt'?{...result,proof:{...result.proof!,salt:'d'.repeat(64)}}:result;
  send(client,{type:'hotel-result',id:command.id,source:'marriott',profile:'synthetic',result:changed,cleanupComplete:scenario!=='cleanup'});
  await rejected(answer,scenario==='cleanup'?'invalid-response':'invalid-response');
 });
});

test('Marriott account proof negotiation owns the shared pending slot',async t=>{
 const {host,client}=await fixture(t),controller=new AbortController(),incoming=message(client),answer=host.marriottAccountProof!(request,controller.signal);void answer.catch(()=>{});await incoming;
 await rejected(host.marriottAccountProof!(request,signal()),'busy');controller.abort();await rejected(answer,'cancelled');
 const ping=message(client);send(client,{type:'ping'});assert.deepEqual(await ping,{type:'pong'});
});

// The credential-free form probe shares the Marriott capability gate (v3) and the
// recovery transport; it carries no credential and never uses recoverMarriott.
test('Marriott form probe negotiates the shared version, sends one credential-free command and binds its result',async t=>{
 const probeRequest={source:'marriott' as const,profile:'synthetic',salt:'c'.repeat(64),action:'probe-form' as const,automaticTimeoutMs:60000};
 const shape={reason:'ready',forms:'one',usernameText:'one',usernameEmail:'none',usernameOther:'none',passwords:'one',submits:'one',signInSubmits:'one',usernameDisabled:false,passwordDisabled:false,submitDisabled:false,actionSameOrigin:true,targetOwn:true};
 const {host,client}=await fixture(t),incoming=message(client),answer=host.probeMarriottForm!(probeRequest,signal());void answer.catch(()=>{});
 const probe=await incoming;assert.equal(probe.type,'hotel-marriott-account-proof-version');
 const next=message(client);send(client,{...probe,version:marriottAccountProofVersion});const command=await next;
 assert.equal(command.type,'hotel-command');assert.deepEqual(command.request,probeRequest);assert.equal(Object.hasOwn(command.request as object,'credential'),false);
 send(client,{type:'hotel-result',id:command.id,source:'marriott',profile:'synthetic',result:{status:'form-shape',shape},cleanupComplete:true});
 assert.deepEqual(await answer,{status:'form-shape',shape});
 await assert.rejects(host.recoverMarriott!(probeRequest as never,signal()),error=>error instanceof HotelHostError&&error.reason==='invalid-response');
});

test('bundled worker negotiates and dispatches Marriott account proof without changing hello',async()=>{
 const bundle=await build({entryPoints:['packages/browser-extension/src/hotel/worker.ts'],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent',plugins:[{name:'marriott-account-fixture',setup(builder){builder.onLoad({filter:/marriott-account-flow\.ts$/},()=>({loader:'ts',contents:`export async function performMarriottAccountProof(r){return {kind:'marriott-account-proof-v1',source:'marriott',profile:r.profile,outcome:'authenticated',stage:'complete',elapsedMs:1,settleObservation:'exact-ready',proof:{salt:r.salt,identityDigest:'${'c'.repeat(64)}'},cleanupComplete:true,branch:null,unavailable:null}}`}));}}]});
 const sent:any[]=[],sockets:any[]=[],event={addListener(){},removeListener(){}};class Socket{static OPEN=1;static CONNECTING=0;readyState=1;onopen?:()=>void;onmessage?:(event:{data:string})=>void;constructor(){sockets.push(this);}send(raw:string){sent.push(JSON.parse(raw));}}
 const context=vm.createContext({crypto:webcrypto,URL,URLSearchParams,TextEncoder,AbortController,Date,Promise,setTimeout,clearTimeout,setInterval:()=>0,clearInterval(){},WebSocket:Socket,importScripts(){},BRIDGE:{url:'ws://127.0.0.1:23456/browser',token},chrome:{tabs:{onCreated:event},action:{setBadgeText:async()=>{}},alarms:{get:async()=>true,onAlarm:event},runtime:{onInstalled:event,onStartup:event,onMessage:event}}});
 vm.runInContext(bundle.outputFiles[0]!.text,context);for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));const socket=sockets[0]!;socket.onopen();assert.deepEqual(sent.shift(),{type:'hello',token,version:hotelProtocolVersion,capabilities:[...hotelCapabilities]});
 const receive=(value:unknown)=>socket.onmessage({data:JSON.stringify(value)});receive({type:'ready'});receive({type:'hotel-marriott-account-proof-version',id:'d'.repeat(32)});assert.deepEqual(sent.shift(),{type:'hotel-marriott-account-proof-version',id:'d'.repeat(32),version:marriottAccountProofVersion});
 receive({type:'hotel-command',id:'e'.repeat(32),request:{...request,budgetMs:20500}});for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));const reply=sent.shift();assert.equal(reply.type,'hotel-result');assert.equal(reply.cleanupComplete,true);assert.deepEqual(reply.result.proof,{salt:request.salt,identityDigest:'c'.repeat(64)});
 // v2 requires the budget: a v1-shaped, out-of-range or extended command is ignored.
 for(const [index,bad] of [request,{...request,budgetMs:14999},{...request,budgetMs:68501},{...request,budgetMs:20500,rawMember:'PRIVATE'}].entries()){receive({type:'hotel-command',id:String(index).repeat(32),request:bad});for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));assert.equal(sent.length,0,JSON.stringify(bad));}
});
