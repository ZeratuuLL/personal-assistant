import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {WebSocket} from 'ws';
import {createHotelHost} from '../../browser-extension/src/hotel/host.js';
import {hotelCapabilities,hotelProtocolVersion} from '../../browser-extension/src/hotel/protocol.js';
import {hyattAccountVersion} from '../../browser-extension/src/hotel/hyatt-account-protocol.js';
import {hyattBootstrapVersion} from '../../browser-extension/src/hotel/hyatt-bootstrap-protocol.js';
import {bootstrapHyattExtensionAccount} from '../src/hyatt-extension-bootstrap.js';
import {recoveryEvents} from '../src/outcome.js';
import type {HyattBootstrapStateAccess,HyattUnboundWorkerState,HyattWorkerBinding} from '../src/hyatt-state.js';

// The real production host and its WebSocket protocol, with a scripted
// extension peer. No browser, provider, credential store or device file is used.
const token='d'.repeat(64),extensionId='a'.repeat(32),origin=`chrome-extension://${extensionId}`,profile='fixture';
async function unusedPort(){const server=net.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const address=server.address();assert.ok(address&&typeof address!=='string');await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));return address.port;}

type Mode='old'|'stale'|'drop'|'success';
function extension(port:number,mode:Mode){
 const client=new WebSocket(`ws://127.0.0.1:${port}/browser`,{origin}),commands:string[]=[],passwords:string[]=[];let attaches=0;
 const send=(value:unknown)=>client.send(JSON.stringify(value));
 client.on('error',()=>{});
 client.on('open',()=>send({type:'hello',token,version:hotelProtocolVersion,capabilities:hotelCapabilities}));
 client.on('message',raw=>{
  const m=JSON.parse(raw.toString());
  if(m.type==='hotel-hyatt-account-version')send({type:m.type,id:m.id,version:hyattAccountVersion});
  else if(m.type==='hotel-hyatt-bootstrap-version'){if(mode==='stale')send({type:m.type,id:m.id,version:hyattBootstrapVersion+1});else if(mode!=='old')send({type:m.type,id:m.id,version:hyattBootstrapVersion});}
  else if(m.type==='hotel-command'){
   commands.push(m.request.action);const reply=(result:unknown)=>send({type:'hotel-result',id:m.id,source:'hyatt',profile,result,cleanupComplete:true});
   if(m.request.action==='attach'){attaches++;reply(attaches===1?{status:'signed-out'}:{status:'authenticated',proof:{salt:m.request.salt,identityDigest:'b'.repeat(64)}});}
   else if(m.request.action==='bootstrap'){passwords.push(m.request.credential.password);if(mode==='drop')client.terminate();else reply({status:'submitted'});}
  }
 });
 return {client,commands,passwords};
}

async function run(mode:Mode){
 const port=await unusedPort(),directory=path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles','hyatt',profile);
 const state:HyattUnboundWorkerState={connection:{version:2,token,port,publicKey:'synthetic',extensionId,extensionDirectory:'extension'},route:{version:1,source:'hyatt',profile,transport:{source:'hilton',profile:'chrome'}}};
 let marker=false,binding:HyattWorkerBinding|undefined,peer:ReturnType<typeof extension>|undefined;
 const access:HyattBootstrapStateAccess={readUnbound:()=>{if(binding)throw Error('bound');return state;},suppressed:()=>marker,suppress:()=>{marker=true;},clear:()=>{marker=false;return true;},
  establish:(_directory,_profile,proof)=>{binding={version:1,source:'hyatt',profile,transport:{source:'hilton',profile:'chrome',extensionId},...proof,establishedAt:1};return binding;}};
 const events:string[]=[],credential={username:'member',lastName:'SURNAME_CANARY',password:'PASSWORD_CANARY'};
 // The production factory, unchanged and uncast; only the scripted peer is added.
 const hostFactory:typeof createHotelHost=async(connection,options)=>{const host=await createHotelHost(connection,options);peer=extension(connection.port,mode);return host;};
 try{
  const result=await bootstrapHyattExtensionAccount(directory,profile,credential,{signal:new AbortController().signal,startedAt:Date.now(),onEvent:event=>events.push(event),hostFactory,state:access});
  return {result,events,marker,binding,commands:peer!.commands,passwords:peer!.passwords,credential};
 }finally{peer?.client.terminate();}
}
function assertFinite(events:string[]){
 assert.ok(new Set(events).size<=23);for(const event of events)assert.ok((recoveryEvents as readonly string[]).includes(event),event);
 assert.doesNotMatch(JSON.stringify(events),/CANARY|member/);
}

test('real host with an old extension refuses bootstrap before suppression or credential dispatch',{timeout:20000},async()=>{
 for(const mode of ['old','stale'] as const){
  const r=await run(mode);
  assert.equal(r.result,'failed');assert.equal(r.marker,false);assert.equal(r.binding,undefined);
  assert.deepEqual(r.commands,['attach']);assert.deepEqual(r.passwords,[]);
  assert.deepEqual(r.events,['hyatt-bootstrap-attach-signed-out','extension-reload-required']);
  assert.deepEqual(r.credential,{username:'',lastName:'',password:''});assertFinite(r.events);
 }
});

test('real host uncertain dispatch keeps suppression and reports the stage',{timeout:20000},async()=>{
 const r=await run('drop');
 assert.equal(r.result,'failed');assert.equal(r.marker,true);assert.equal(r.binding,undefined);assert.deepEqual(r.commands,['attach','bootstrap']);
 for(const event of ['hyatt-bootstrap-attach-signed-out','hyatt-bootstrap-armed','hyatt-bootstrap-dispatch-failed','hotel-cleanup-failed','password-effect-unknown'])assert.ok(r.events.includes(event),event);
 assert.deepEqual(r.credential,{username:'',lastName:'',password:''});assertFinite(r.events);
});

test('real host bootstrap round trip publishes only after a separate fresh attach proof',{timeout:20000},async()=>{
 const r=await run('success');
 assert.equal(r.result,'authenticated');assert.equal(r.marker,false);assert.equal(r.binding?.identityDigest,'b'.repeat(64));
 assert.deepEqual(r.commands,['attach','bootstrap','attach']);assert.deepEqual(r.passwords,['PASSWORD_CANARY']);
 for(const event of ['hyatt-bootstrap-attach-signed-out','hyatt-bootstrap-armed','account-bound','session-authenticated'])assert.ok(r.events.includes(event),event);
 assert.equal(r.events.includes('password-effect-unknown'),false);
 assert.deepEqual(r.credential,{username:'',lastName:'',password:''});assertFinite(r.events);
});
