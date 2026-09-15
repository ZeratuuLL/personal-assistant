import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {WebSocket} from 'ws';
import {createAccountHost} from '../../credential-worker/src/extension-host.js';
import {binding} from '../../browser-extension/src/protocol.js';
import {firefoxModeCapability} from '../../browser-extension/src/firefox-mode.js';
async function connection(){
 const server=net.createServer();await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const port=(server.address() as net.AddressInfo).port;await new Promise<void>(r=>server.close(()=>r()));
 return {port,token:'a'.repeat(64),extensionId:'a'.repeat(32),origin:'moz-extension://11111111-2222-3333-4444-555555555555'};
}
test('exclusive listener precedes preparation; a concurrent request cannot restart the browser',async()=>{
 const c=await connection();let release!:()=>void,entered!:()=>void,secondPrepared=false;
 const started=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);
 const first=createAccountHost(c,{prepare:async()=>{entered();await gate;}});await started;
 try{
  await assert.rejects(createAccountHost(c,{prepare:async()=>{secondPrepared=true;}}),{reason:'busy'});
  assert.equal(secondPrepared,false);
  const ws=new WebSocket(`ws://127.0.0.1:${c.port}/browser`,{origin:c.origin});
  await new Promise<void>((resolve,reject)=>{ws.once('error',()=>resolve());ws.once('open',()=>{ws.terminate();reject(Error('connected before preparation'));});});
 }finally{release();await(await first).close();}
});
test('failed preparation releases its listener, allowing the next operation',async()=>{
 const c=await connection(),cause=Error('prepare cancelled');
 await assert.rejects(createAccountHost(c,{prepare:async()=>{throw cause;}}),e=>e===cause);
 const host=await createAccountHost(c);await host.close();
});
test('Firefox rejects an authenticated old extension even when it connects before wait',async()=>{
 const c=await connection(),host=await createAccountHost(c,{firefoxMode:'headless'});
 const ws=new WebSocket(`ws://127.0.0.1:${c.port}/browser`,{origin:c.origin});
 ws.on('open',()=>ws.send(JSON.stringify({type:'hello',token:c.token,...binding()})));
 try{
  await new Promise<void>(resolve=>ws.once('close',()=>resolve()));
  await assert.rejects(host.wait(new AbortController().signal,1000),{reason:'reload-required'});
 }finally{ws.terminate();await host.close();}
});
test('headless lease sends mode only on Delta search and refuses human commands before dispatch',async()=>{
 const c=await connection(),host=await createAccountHost(c,{firefoxMode:'headless'});
 const ws=new WebSocket(`ws://127.0.0.1:${c.port}/browser`,{origin:c.origin});let commands=0;
 ws.on('open',()=>ws.send(JSON.stringify({type:'hello',token:c.token,...binding(),capabilities:[...binding().capabilities,firefoxModeCapability]})));
 ws.on('message',raw=>{
  const m=JSON.parse(raw.toString());assert.equal(m.runtimeMode,'headless');
  if(m.type==='account-command'){commands++;ws.send(JSON.stringify({type:'account-result',id:m.id,source:'delta',profile:'fixture',ok:true,cleanupComplete:true,result:{status:'search-error',reason:'no-results'}}));}
 });
 try{
  const signal=new AbortController().signal;await host.wait(signal,2000);
  await assert.rejects(host.run({action:'manual',source:'delta',profile:'fixture',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)}},signal),{reason:'invalid-response'});
  assert.equal(commands,0);
  const result=await host.run({action:'delta-dom-search',source:'delta',profile:'fixture',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},query:{origin:'SEA',destination:'LAX',depart:'2026-12-18',returnDate:null,outboundFlight:null,outboundFare:null}},signal);
  assert.equal(result.status,'search-error');assert.equal(commands,1);
 }finally{ws.terminate();await host.close();}
});


test('runtime busy/cancellation stays actionable rather than becoming an unknown source error',async()=>{
 const {mapExtensionTransport}=await import('../src/providers/extension-session.js');
 const {BridgeError}=await import('../../browser-extension/src/errors.js');
 for(const [runtime,flight] of [['PROFILE_BUSY','PROFILE_BUSY'],['CANCELLED','LOGIN_CANCELLED'],['BROWSER_CONNECTION_REQUIRED','BROWSER_CONNECTION_REQUIRED']] as const)
  assert.throws(()=>mapExtensionTransport(new BridgeError(runtime)),{code:flight});
});
