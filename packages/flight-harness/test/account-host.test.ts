import {firefoxModeCapability} from '../../browser-extension/src/firefox-mode.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {WebSocket} from 'ws';
import {createAccountHost} from '../../credential-worker/src/extension-host.js';
import {binding} from '../../browser-extension/src/protocol.js';
async function port():Promise<number>{const server=net.createServer();await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const value=(server.address() as net.AddressInfo).port;await new Promise<void>(r=>server.close(()=>r()));return value;}
test('private account channel has no HTTP credential endpoint and refuses raw identity in public checks',async()=>{
 const connection={port:await port(),token:'a'.repeat(64),extensionId:'a'.repeat(32)};
 const host=await createAccountHost(connection);let ws:WebSocket|undefined;
 try {
  const http=await fetch(`http://127.0.0.1:${connection.port}/command`,{method:'POST',headers:{authorization:'Bearer '+connection.token},body:JSON.stringify({credential:{username:'SYNTHETIC',password:'SYNTHETIC'}})});
  assert.equal(http.status,404);assert.equal(await http.text(),'');
  ws=new WebSocket(`ws://127.0.0.1:${connection.port}/browser`,{origin:'chrome-extension://'+connection.extensionId});
  ws.on('open',()=>ws!.send(JSON.stringify({type:'hello',token:connection.token,...binding()})));
  ws.on('message',raw=>{
   const m=JSON.parse(raw.toString());if(m.type==='account-command')ws!.send(JSON.stringify({type:'account-result',id:m.id,source:m.request.source,profile:m.request.profile,ok:true,result:{status:'authenticated',identity:'MUST_NOT_RETURN',passwordAttempted:false}}));
  });
  const signal=new AbortController().signal;await host.wait(signal,2000);
  await assert.rejects(host.run({action:'check',source:'delta',profile:'fixture',expected:null},signal),{reason:'invalid-response'});
 }finally{ws?.terminate();await host.close();}
});
test('private account channel pins source/profile',async()=>{
 const connection={port:await port(),token:'b'.repeat(64),extensionId:'b'.repeat(32)};
 const host=await createAccountHost(connection);let ws:WebSocket|undefined;
 try {
  ws=new WebSocket(`ws://127.0.0.1:${connection.port}/browser`,{origin:'chrome-extension://'+connection.extensionId});
  ws.on('open',()=>ws!.send(JSON.stringify({type:'hello',token:connection.token,...binding()})));
  let mode='mismatch';
  ws.on('message',raw=>{const m=JSON.parse(raw.toString());if(m.type==='account-command'&&mode==='mismatch')ws!.send(JSON.stringify({type:'account-result',id:m.id,source:m.request.source,profile:'different',ok:true,result:{status:'signed-out',stage:'session'}}));});
  const signal=new AbortController().signal;await host.wait(signal,2000);
  await assert.rejects(host.run({action:'check',source:'united',profile:'fixture',expected:null},signal),{reason:'invalid-response'});
 }finally{ws?.terminate();await host.close();}
});

test('old authenticated extension reports reload before any account command', async () => {
 for (const hello of [
  {...binding(),capabilities:binding().capabilities.map(c=>c==='delta-flight-search-v17'?'delta-flight-search-v16':c)},
  {...binding(),capabilities:binding().capabilities.map(c=>c==='united-flight-search-v15'?'united-flight-search-v14':c)},
  { version: 2, source: 'delta', profile: 'fixture', capabilities: ['delta-resources', 'delta-session-probe'] },
  { version: 3, capabilities: ['delta-resources', 'delta-session-probe'] },
  { version: 3, capabilities: ['delta-resources', 'delta-session-probe', 'account-check', 'account-recover'] },
 ]) {
  const connection = { port: await port(), token: 'c'.repeat(64), extensionId: 'c'.repeat(32) };
  const host = await createAccountHost(connection);
  const ws = new WebSocket(`ws://127.0.0.1:${connection.port}/browser`, { origin: 'chrome-extension://' + connection.extensionId });
  let commands = 0;
  ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', token: connection.token, ...hello })));
  ws.on('message', raw => { if (JSON.parse(raw.toString()).type === 'account-command') commands++; });
  try {
   await assert.rejects(host.wait(new AbortController().signal, 1000), { reason: 'reload-required' });
   assert.equal(commands, 0);
  } finally { ws.terminate(); await host.close(); }
 }
});

test('unknown sender cannot provoke a reload status with an invalid connection token', async () => {
 const connection = { port: await port(), token: 'd'.repeat(64), extensionId: 'd'.repeat(32) };
 const host = await createAccountHost(connection);
 const ws = new WebSocket(`ws://127.0.0.1:${connection.port}/browser`, { origin: 'chrome-extension://' + connection.extensionId });
 ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', token: 'e'.repeat(64), version: 2, source: 'delta', profile: 'fixture', capabilities: [] })));
 try {
  await assert.rejects(host.wait(new AbortController().signal, 150), { reason: 'connection-required' });
 } finally { ws.terminate(); await host.close(); }
});

test('verification progress is correlated and extends only its recover request until final result',async()=>{
 for(const mode of ['valid','manual','duplicate','scope','check'] as const){
  const connection={port:await port(),token:'f'.repeat(64),extensionId:'f'.repeat(32)};
  const host=await createAccountHost(connection);const ws=new WebSocket('ws://127.0.0.1:'+connection.port+'/browser',{origin:'chrome-extension://'+connection.extensionId});let progress=0;let final:ReturnType<typeof setTimeout>|undefined;
  ws.on('open',()=>ws.send(JSON.stringify({type:'hello',token:connection.token,...binding()})));
  ws.on('message',raw=>{const m=JSON.parse(raw.toString());if(m.type!=='account-command')return;
   const event={type:'account-progress',id:m.id,source:m.request.source,profile:mode==='scope'?'other':m.request.profile,event:'verification-ready'};
   ws.send(JSON.stringify(event));if(mode==='duplicate')ws.send(JSON.stringify(event));
   if(mode==='valid'||mode==='manual')final=setTimeout(()=>ws.send(JSON.stringify({type:'account-result',id:m.id,source:m.request.source,profile:m.request.profile,ok:true,result:mode==='manual'?{status:'authenticated',verified:true}:{status:'authenticated',identity:'SYNTHETIC_ACCOUNT',passwordAttempted:true}})),120);
  });
  try{
   const signal=new AbortController().signal;await host.wait(signal,2000);
   const request=mode==='manual'?{action:'manual' as const,source:'united' as const,profile:'fixture',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)}}:mode==='check'?{action:'check' as const,source:'united' as const,profile:'fixture',expected:null}:{action:'recover' as const,source:'united' as const,profile:'fixture',expected:null,credential:{username:'SYNTHETIC_ACCOUNT',password:'SYNTHETIC_PASSWORD'}};
   const result=host.run(request,signal,40,()=>{progress++;});
   if(mode==='valid'||mode==='manual'){assert.equal((await result).status,'authenticated');assert.equal(progress,1);}else await assert.rejects(result,{reason:'invalid-response'});
  }finally{clearTimeout(final);ws.terminate();await host.close();}
 }
});

test('Firefox account channel requires the exact pinned extension origin and token',async()=>{
 const connection={port:await port(),token:'e'.repeat(64),extensionId:'e'.repeat(32),origin:'moz-extension://11111111-2222-3333-4444-555555555555'};
 const host=await createAccountHost(connection);let ws:WebSocket|undefined;
 try{
  for(const origin of ['moz-extension://aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee','chrome-extension://'+connection.extensionId]){
   const rejected=new WebSocket(`ws://127.0.0.1:${connection.port}/browser`,{origin});
   await new Promise<void>((resolve,reject)=>{rejected.once('error',()=>resolve());rejected.once('open',()=>{rejected.terminate();reject(Error('wrong origin accepted'));});});
  }
  ws=new WebSocket(`ws://127.0.0.1:${connection.port}/browser`,{origin:connection.origin});
  ws.on('open',()=>ws!.send(JSON.stringify({type:'hello',token:connection.token,...binding(),capabilities:[...binding().capabilities,firefoxModeCapability]})));
  ws.on('message',raw=>{const m=JSON.parse(raw.toString());if(m.type==='account-command')ws!.send(JSON.stringify({type:'account-result',id:m.id,source:m.request.source,profile:m.request.profile,ok:true,cleanupComplete:true,result:{status:'authenticated',verified:true}}));});
  const signal=new AbortController().signal;await host.wait(signal,2000);
  assert.equal((await host.run({action:'check',source:'united',profile:'fixture',expected:null},signal)).status,'authenticated');
 }finally{ws?.terminate();await host.close();}
 await assert.rejects(createAccountHost({...connection,origin:'moz-extension://*'}),{reason:'invalid-response'});
});

test('ordinary Firefox search host carries exact injection diagnostics after verified cleanup',async()=>{
 const connection={port:await port(),token:'e'.repeat(64),extensionId:'e'.repeat(32),origin:'moz-extension://11111111-2222-3333-4444-555555555555'};
 const host=await createAccountHost(connection,{firefoxMode:'headless'});
 const ws=new WebSocket(`ws://127.0.0.1:${connection.port}/browser`,{origin:connection.origin});
 const result={status:'search-error',reason:'execution-open-filter-injection-failed',injection:{phase:'outbound',action:'open-filter',substep:'observer-read',point:'run',kind:'native-error',native:'script-type',actionEffect:'not-attempted'}};
 ws.on('open',()=>ws.send(JSON.stringify({type:'hello',token:connection.token,...binding(),capabilities:[...binding().capabilities,firefoxModeCapability]})));
 ws.on('message',raw=>{const m=JSON.parse(raw.toString());if(m.type==='account-command')ws.send(JSON.stringify({type:'account-result',id:m.id,source:m.request.source,profile:m.request.profile,ok:true,cleanupComplete:true,result}));});
 try{
  const signal=new AbortController().signal;await host.wait(signal,2000);
  assert.deepEqual(await host.run({action:'delta-dom-search',source:'delta',profile:'fixture',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},query:{origin:'SEA',destination:'LAX',depart:'2027-01-12',returnDate:null,outboundFlight:null,outboundFare:null}},signal),result);
 }finally{ws.terminate();await host.close();}
});
