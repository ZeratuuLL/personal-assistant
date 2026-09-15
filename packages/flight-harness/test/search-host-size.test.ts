import {firefoxModeCapability} from '../../browser-extension/src/firefox-mode.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {WebSocket} from 'ws';
import {createAccountHost} from '../../credential-worker/src/extension-host.js';
import {binding} from '../../browser-extension/src/protocol.js';
import {unitedProducts,validUnitedSearchResult,type UnitedSearchRequest} from '../../browser-extension/src/united-search-protocol.js';

const request:UnitedSearchRequest={action:'united-search',source:'united',profile:'fixture',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},query:{origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null}};
function largeResult(){
 const row={key:'',origin:'SEA',destination:'SFO',departureTime:'17:23',arrivalTime:'19:38',arrivalDate:'2026-11-09',durationMinutes:135,stops:3,cabins:['ECO-BASIC'],
  segments:Array.from({length:4},()=>({origin:'SEA',destination:'SFO',departureTime:'17:23',arrivalTime:'19:38',arrivalDayOffset:3,durationMinutes:10080,connectionMinutes:10080,flightNumber:'UA9999',operatingAirline:'A'.repeat(160)})),
  fares:Object.keys(unitedProducts).map(product=>({product,amount:1000000,from:true}))};
 return {status:'captured',data:{phase:'outbound',options:Array.from({length:250},(_,i)=>({...row,key:'"'.repeat(597)+String(i).padStart(3,'0')})),selectedOutbound:null}};
}
for(const mode of ['large','oversize','wrong-profile'] as const)test('private flight channel enforces its complete frame contract: '+mode,{timeout:10000},async()=>{
 const server=net.createServer();await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as net.AddressInfo).port;await new Promise<void>(r=>server.close(()=>r()));
 const connection={port,token:'c'.repeat(64),extensionId:'c'.repeat(32)},host=await createAccountHost(connection);
 const ws=new WebSocket(`ws://127.0.0.1:${port}/browser`,{origin:'chrome-extension://'+connection.extensionId});
 const result=largeResult();assert.ok(validUnitedSearchResult(result));assert.ok(Buffer.byteLength(JSON.stringify(result))<900000);
 let sentBytes=0;
 ws.on('error',()=>{});
 ws.on('open',()=>ws.send(JSON.stringify({type:'hello',token:connection.token,...binding()})));
 ws.on('message',raw=>{
  const message=JSON.parse(raw.toString());if(message.type!=='account-command')return;
  let text=JSON.stringify({type:'account-result',id:message.id,source:'united',profile:mode==='wrong-profile'?'other':'fixture',ok:true,result});
  if(mode==='oversize')text+=' '.repeat(1000001-Buffer.byteLength(text));
  sentBytes=Buffer.byteLength(text);ws.send(text);
 });
 try{
  const signal=new AbortController().signal;await host.wait(signal,2000);
  const operation=host.run(request,signal,3000);
  if(mode==='large')assert.deepEqual(await operation,result);
  else await assert.rejects(operation,{reason:mode==='oversize'?'connection-required':'invalid-response'});
  assert.ok(sentBytes>800000);assert.ok(mode==='oversize'?sentBytes>1000000:sentBytes<990000);
 }finally{ws.terminate();await host.close();}
});

for(const mode of ['observe','cancel','bounded'] as const)test('search host handles explicit absence of a deadline: '+mode,async()=>{
 const server=net.createServer();await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as net.AddressInfo).port;await new Promise<void>(r=>server.close(()=>r()));
 const connection={port,token:'c'.repeat(64),extensionId:'c'.repeat(32),...(mode==='bounded'?{}:{origin:'moz-extension://12345678-1234-1234-1234-123456789abc'})},host=await createAccountHost(connection);
 const ws=new WebSocket(`ws://127.0.0.1:${port}/browser`,{origin:connection.origin??'chrome-extension://'+connection.extensionId});
 const controller=new AbortController();let replyTimer:ReturnType<typeof setTimeout>|undefined;
 ws.on('error',()=>{});ws.on('open',()=>ws.send(JSON.stringify({type:'hello',token:connection.token,...binding(),capabilities:connection.origin?[...binding().capabilities,firefoxModeCapability]:binding().capabilities})));
 ws.on('message',raw=>{
  const message=JSON.parse(raw.toString());if(message.type==='account-cancel'){ws.send(JSON.stringify({type:'account-result',id:message.id,source:'united',profile:'fixture',ok:true,...(connection.origin?{cleanupComplete:true}:{}),result:{status:'search-error',reason:'cancelled'}}));return;}if(message.type!=='account-command')return;
  replyTimer=setTimeout(()=>{
   if(mode==='cancel'){controller.abort();return;}
   if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'account-result',id:message.id,source:'united',profile:'fixture',ok:true,...(connection.origin?{cleanupComplete:true}:{}),result:{status:'search-error',reason:'no-results'}}));
  },100);
 });
 try{
  await host.wait(controller.signal,2000);const operation=host.run(request,controller.signal,mode==='bounded'?20:null);
  if(mode==='observe')assert.deepEqual(await operation,{status:'search-error',reason:'no-results'});
  else await assert.rejects(operation,{reason:mode==='bounded'?'timeout':'cancelled'});
 }finally{clearTimeout(replyTimer);ws.terminate();await host.close();}
});
