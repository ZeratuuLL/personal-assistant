import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import net from 'node:net';
import {WebSocket} from 'ws';
import {createHotelHost,HotelHostError} from '../src/hotel/host.js';
import {hotelCapabilities,hotelProtocolVersion} from '../src/hotel/protocol.js';
import {hyattAccountVersion,type HyattAccountCheckRequest} from '../src/hotel/hyatt-account-protocol.js';
import {hyattRecoveryVersion,type HyattRecoveryRequest} from '../src/hotel/hyatt-recovery-protocol.js';

const token='a'.repeat(64),extensionId='a'.repeat(32),origin=`chrome-extension://${extensionId}`;
const expected={salt:'b'.repeat(64),identityDigest:'c'.repeat(64)};
const checkRequest:HyattAccountCheckRequest={source:'hyatt',profile:'synthetic',action:'check',expected};
const recoveryRequest=():HyattRecoveryRequest=>({source:'hyatt',profile:'synthetic',action:'recover',expected,credential:{username:'member',lastName:'Guest',password:'secret'},automaticTimeoutMs:60000});
const signal=()=>new AbortController().signal;
async function unusedPort(){const server=net.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const address=server.address();assert.ok(address&&typeof address!=='string');await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));return address.port;}
async function message(client:WebSocket){const [raw]=await once(client,'message',{signal:AbortSignal.timeout(2000)});return JSON.parse(raw.toString()) as Record<string,any>;}
function send(client:WebSocket,value:unknown){client.send(JSON.stringify(value));}
function rejected(promise:Promise<unknown>,reason:HotelHostError['reason']){return assert.rejects(promise,error=>error instanceof HotelHostError&&error.reason===reason);}
async function fixture(t:TestContext){const port=await unusedPort(),host=await createHotelHost({port,token,extensionId});const client=new WebSocket(`ws://127.0.0.1:${port}/browser`,{origin});client.on('error',()=>{});await once(client,'open');const ready=message(client);send(client,{type:'hello',token,version:hotelProtocolVersion,capabilities:hotelCapabilities});assert.deepEqual(await ready,{type:'ready'});t.after(async()=>{client.terminate();await host.close();});return {host,client};}

test('Hyatt account check requires an exact version probe and exact bound response',async t=>{
 const {host,client}=await fixture(t);const incoming=message(client),answer=host.checkHyatt!(checkRequest,signal());void answer.catch(()=>{});
 const probe=await incoming;assert.equal(probe.type,'hotel-hyatt-account-version');assert.match(probe.id,/^[a-f0-9]{32}$/);
 const commandMessage=message(client);send(client,{type:probe.type,id:probe.id,version:hyattAccountVersion});const command=await commandMessage;assert.deepEqual(command.request,checkRequest);
 const result={status:'authenticated',proof:expected};send(client,{type:'hotel-result',id:command.id,source:'hyatt',profile:'synthetic',result,cleanupComplete:true});assert.deepEqual(await answer,result);
});
test('Hyatt account attach transports only a fresh salt and accepts its bound proof',async t=>{
 const {host,client}=await fixture(t),request={source:'hyatt' as const,profile:'synthetic',action:'attach' as const,salt:'e'.repeat(64)},incoming=message(client),answer=host.checkHyatt!(request,signal());void answer.catch(()=>{});
 const probe=await incoming,next=message(client);assert.equal(probe.type,'hotel-hyatt-account-version');send(client,{...probe,version:hyattAccountVersion});const command=await next;assert.deepEqual(command.request,request);assert.equal('expected' in command.request,false);
 const result={status:'authenticated',proof:{salt:request.salt,identityDigest:'f'.repeat(64)}};send(client,{type:'hotel-result',id:command.id,source:'hyatt',profile:'synthetic',result,cleanupComplete:true});assert.deepEqual(await answer,result);
});

test('Hyatt recovery negotiates independently and clears caller credential after use',async t=>{
 const {host,client}=await fixture(t),request={...recoveryRequest(),automaticTimeoutMs:1000};const progress:string[]=[];const incoming=message(client),answer=host.recoverHyatt!(request,signal(),event=>progress.push(event));void answer.catch(()=>{});
 const probe=await incoming;assert.equal(probe.type,'hotel-hyatt-recovery-version');const commandMessage=message(client);send(client,{type:probe.type,id:probe.id,version:hyattRecoveryVersion});const command=await commandMessage;
 assert.equal(command.request.credential.password,'secret');send(client,{type:'hotel-progress',id:command.id,source:'hyatt',profile:'synthetic',event:'verification-ready'});send(client,{type:'hotel-progress',id:command.id,source:'hyatt',profile:'synthetic',event:'verification-ready'});await new Promise(resolve=>setTimeout(resolve,1100));assert.deepEqual(progress,['verification-ready']);
 const result={status:'provisional-authenticated',proof:expected};send(client,{type:'hotel-result',id:command.id,source:'hyatt',profile:'synthetic',result,cleanupComplete:true});assert.deepEqual(await answer,result);
 assert.deepEqual(request.credential,{username:'',lastName:'',password:''});
});

test('Hyatt transport rejects stale probes, mismatched proofs, and incomplete cleanup',async t=>{
 await t.test('stale version sends no command',async child=>{const {host,client}=await fixture(child),incoming=message(client),answer=host.checkHyatt!(checkRequest,signal());void answer.catch(()=>{});const probe=await incoming;send(client,{type:probe.type,id:probe.id,version:hyattAccountVersion+1});await rejected(answer,'update-required');});
 await t.test('mismatched proof',async child=>{const {host,client}=await fixture(child),incoming=message(client),answer=host.checkHyatt!(checkRequest,signal());void answer.catch(()=>{});const probe=await incoming,next=message(client);send(client,{...probe,version:hyattAccountVersion});const command=await next;send(client,{type:'hotel-result',id:command.id,source:'hyatt',profile:'synthetic',result:{status:'authenticated',proof:{...expected,identityDigest:'d'.repeat(64)}},cleanupComplete:true});await rejected(answer,'invalid-response');});
 await t.test('cleanup acknowledgement',async child=>{const {host,client}=await fixture(child),request=recoveryRequest(),incoming=message(client),answer=host.recoverHyatt!(request,signal());void answer.catch(()=>{});const probe=await incoming,next=message(client);send(client,{...probe,version:hyattRecoveryVersion});const command=await next;send(client,{type:'hotel-result',id:command.id,source:'hyatt',profile:'synthetic',result:{status:'provisional-authenticated',proof:expected},cleanupComplete:false});await rejected(answer,'cleanup-failed');assert.equal(request.credential.password,'');});
});

for(const action of ['manual-check','manual-attach'] as const)test(`Hyatt ${action} negotiates v3 and delivers one scoped progress event`,async t=>{
 const {host,client}=await fixture(t),request=action==='manual-check'?{source:'hyatt' as const,profile:'synthetic',action,expected}:{source:'hyatt' as const,profile:'synthetic',action,salt:expected.salt},progress:string[]=[],incoming=message(client),answer=host.checkHyatt!(request,signal(),undefined,event=>progress.push(event));void answer.catch(()=>{});
 const probe=await incoming,next=message(client);send(client,{...probe,version:hyattAccountVersion});const command=await next;assert.deepEqual(command.request,request);assert.equal(Object.hasOwn(command.request,'credential'),false);
 const event={type:'hotel-progress',id:command.id,source:'hyatt',profile:'synthetic',event:'login-required'};send(client,event);send(client,event);
 const result={status:'authenticated',proof:expected};send(client,{type:'hotel-result',id:command.id,source:'hyatt',profile:'synthetic',result,cleanupComplete:true});assert.deepEqual(await answer,result);assert.deepEqual(progress,['login-required']);
});
test('Hyatt manual progress cannot change profile scope',async t=>{
 const {host,client}=await fixture(t),request={source:'hyatt' as const,profile:'synthetic',action:'manual-check' as const,expected},incoming=message(client),answer=host.checkHyatt!(request,signal(),undefined,()=>assert.fail('Wrong scope'));void answer.catch(()=>{});
 const probe=await incoming,next=message(client);send(client,{...probe,version:hyattAccountVersion});const command=await next;send(client,{type:'hotel-progress',id:command.id,source:'hyatt',profile:'other',event:'login-required'});await rejected(answer,'invalid-response');
});
test('Hyatt manual progress never renews the fixed caller deadline',async t=>{
 const {host,client}=await fixture(t),request={source:'hyatt' as const,profile:'synthetic',action:'manual-check' as const,expected},incoming=message(client),answer=host.checkHyatt!(request,signal(),100);void answer.catch(()=>{});
 const probe=await incoming,next=message(client);send(client,{...probe,version:hyattAccountVersion});const command=await next,cancel=message(client);send(client,{type:'hotel-progress',id:command.id,source:'hyatt',profile:'synthetic',event:'login-required'});const cancelled=await cancel;assert.equal(cancelled.type,'hotel-cancel');assert.equal(cancelled.id,command.id);
 send(client,{type:'hotel-result',id:command.id,source:'hyatt',profile:'synthetic',result:{status:'cancelled'},cleanupComplete:true});await rejected(answer,'timeout');
});
