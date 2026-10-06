import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import net from 'node:net';
import {WebSocket} from 'ws';
import {createHotelHost,HotelHostError} from '../src/hotel/host.js';
import {hotelCapabilities,hotelProtocolVersion,ihgAccountVersion} from '../src/hotel/protocol.js';
import type {IhgOwnershipRequest} from '../src/hotel/ihg-ownership-protocol.js';

const token='a'.repeat(64),extensionId='a'.repeat(32),origin=`chrome-extension://${extensionId}`;
const request:IhgOwnershipRequest={source:'ihg',profile:'synthetic',action:'inspect-ownership',expected:{salt:'b'.repeat(64),identityDigest:'c'.repeat(64)}};
const signal=()=>new AbortController().signal;
async function unusedPort(){const server=net.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const address=server.address();assert.ok(address&&typeof address!=='string');await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));return address.port;}
async function message(client:WebSocket){const [raw]=await once(client,'message',{signal:AbortSignal.timeout(2000)});return JSON.parse(raw.toString()) as Record<string,unknown>;}
function send(client:WebSocket,value:unknown){client.send(JSON.stringify(value));}
function rejected(promise:Promise<unknown>,reason:HotelHostError['reason']){return assert.rejects(promise,error=>error instanceof HotelHostError&&error.reason===reason);}
async function fixture(t:TestContext){const port=await unusedPort(),host=await createHotelHost({port,token,extensionId});const client=new WebSocket(`ws://127.0.0.1:${port}/browser`,{origin});client.on('error',()=>{});await once(client,'open');const ready=message(client);send(client,{type:'hello',token,version:hotelProtocolVersion,capabilities:hotelCapabilities});assert.deepEqual(await ready,{type:'ready'});t.after(async()=>{client.terminate();await host.close();});return {host,client};}

test('IHG ownership inspection negotiates the IHG account version and sends one credential-free command',async t=>{
 assert.equal(ihgAccountVersion,15);
 const {host,client}=await fixture(t),incoming=message(client),answer=host.inspectIhgOwnership!(request,signal());void answer.catch(()=>{});
 const probe=await incoming;assert.equal(probe.type,'hotel-ihg-account-version');
 const next=message(client);send(client,{...probe,version:ihgAccountVersion});const command=await next;
 assert.equal(command.type,'hotel-command');assert.deepEqual(command.request,request);
 send(client,{type:'hotel-result',id:command.id,source:'ihg',profile:'synthetic',result:{status:'ownership',ownership:'stale-v2-live'},cleanupComplete:true});
 assert.deepEqual(await answer,{status:'ownership',ownership:'stale-v2-live'});
});

// Results are bound to the target: a preflight outcome only for the preflight target.
test('IHG recovery preflight sends only the target and binds its finite outcome',async t=>{
 const preflight={...request,target:'recovery-preflight' as const};
 {const {host,client}=await fixture(t),incoming=message(client),answer=host.inspectIhgOwnership!(preflight,signal());void answer.catch(()=>{});
  const probe=await incoming,next=message(client);send(client,{...probe,version:ihgAccountVersion});const command=await next;assert.deepEqual(command.request,preflight);
  send(client,{type:'hotel-result',id:command.id,source:'ihg',profile:'synthetic',result:{status:'preflight',outcome:'authenticated'},cleanupComplete:true});
  assert.deepEqual(await answer,{status:'preflight',outcome:'authenticated'});}
 for(const [scope,result] of [[preflight,{status:'ownership',ownership:'stale-v2-live'}],[request,{status:'preflight',outcome:'authenticated'}],[preflight,{status:'preflight',outcome:'authenticated',proof:request.expected}]] as const){
  await t.test(JSON.stringify(result).slice(0,60),async child=>{
   const {host,client}=await fixture(child),incoming=message(client),answer=host.inspectIhgOwnership!(scope,signal());void answer.catch(()=>{});
   const probe=await incoming,next=message(client);send(client,{...probe,version:ihgAccountVersion});const command=await next;
   send(client,{type:'hotel-result',id:command.id,source:'ihg',profile:'synthetic',result,cleanupComplete:true});await rejected(answer,'invalid-response');
  });
 }
});

test('IHG ownership inspection refuses old extensions, account-shaped results and malformed requests',async t=>{
 await t.test('old extension',async child=>{
  const {host,client}=await fixture(child),incoming=message(client),answer=host.inspectIhgOwnership!(request,signal());void answer.catch(()=>{});
  const probe=await incoming,next=message(client);void next.catch(()=>{});send(client,{...probe,version:ihgAccountVersion-1});
  await rejected(answer,'update-required');await assert.rejects(next,'no command is dispatched');
 });
 await t.test('account-shaped or extended result',async child=>{
  for(const result of [{status:'authenticated',proof:request.expected,confirmation:null},{status:'ownership',ownership:'stale-v2-live',root:20}]){
   const {host,client}=await fixture(child),incoming=message(client),answer=host.inspectIhgOwnership!(request,signal());void answer.catch(()=>{});
   const probe=await incoming,next=message(client);send(client,{...probe,version:ihgAccountVersion});const command=await next;
   send(client,{type:'hotel-result',id:command.id,source:'ihg',profile:'synthetic',result,cleanupComplete:true});await rejected(answer,'invalid-response');
  }
 });
 await t.test('malformed request',async child=>{
  const {host}=await fixture(child);
  await rejected(host.inspectIhgOwnership!({...request,credential:{username:'x',password:'y'}} as never,signal()),'invalid-response');
 });
});
