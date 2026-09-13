import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {createHost} from '../src/host.js';
import {binding,legacyBinding,requireOperation,resourceSummary,commandPolicy} from '../src/protocol.js';
const token='a'.repeat(64),origin='chrome-extension://'+'a'.repeat(32),bound=binding(),scope={source:'delta',profile:'one'};
const options={token,origin,binding:bound,operation:requireOperation,result:resourceSummary};
const result={authentication:'unverified',resources:['document','page-data'].map(label=>({label,status:200,type:'basic',redirected:false,durationMs:3,content:label==='document'?'html':'json-object',formMarkers:label==='document'?false:null,keyCount:label==='page-data'?1:null}))};
async function hello(port:number,changes:Record<string,unknown>={}){
 const client=new WebSocket(`ws://127.0.0.1:${port}/browser`,{origin});client.on('error',()=>{});await once(client,'open');
 const incoming=once(client,'message');client.send(JSON.stringify({type:'hello',token,...bound,...changes}));const [data]=await incoming;
 return {client,message:JSON.parse(data.toString())};
}
test('pinned origin/token, protocol and exact hello checks fail with distinct outcomes',async()=>{
 const host=await createHost(options);try{
  const badOrigin=new WebSocket(`ws://127.0.0.1:${host.port}/browser`,{origin:'chrome-extension://'+'b'.repeat(32)});
  await assert.rejects(once(badOrigin,'open'));badOrigin.terminate();
  const badToken=new WebSocket(`ws://127.0.0.1:${host.port}/browser`,{origin});await once(badToken,'open');const done=once(badToken,'close');badToken.send(JSON.stringify({type:'hello',token:'b'.repeat(64),...bound}));await done;assert.equal(host.connected(),false);
  for(const [changes,code] of [[{version:bound.version-1},'EXTENSION_RELOAD_REQUIRED'],[{capabilities:[]},'EXTENSION_RELOAD_REQUIRED'],[{profile:'other'},'EXTENSION_RELOAD_REQUIRED']] as const){
   const wait=assert.rejects(host.waitForConnection(2000),{code});const {client,message}=await hello(host.port,changes);assert.equal(message.code,code);await wait;client.terminate();
  }
  assert.equal((await fetch(`http://127.0.0.1:${host.port}/status`)).status,403);
  assert.equal((await fetch(`http://127.0.0.1:${host.port}/command`,{method:'POST',headers:{Authorization:'Bearer '+token},body:'x'.repeat(4097)})).status,413);
 }finally{await host.close();}
});
test('a second live browser cannot take over, commands serialize and untrusted fields fail closed',async()=>{
 const host=await createHost(options);const {client}=await hello(host.port);try{
  const duplicate=await hello(host.port);assert.equal(duplicate.message.code,'PROFILE_BUSY');duplicate.client.terminate();
  assert.equal(host.connected(),true);
  let incoming=once(client,'message');let answer=host.command('delta-resources',scope);await assert.rejects(host.command('delta-resources',scope),{code:'PROFILE_BUSY'});
  let [raw]=await incoming;client.send(JSON.stringify({type:'result',...scope,id:JSON.parse(raw.toString()).id,ok:true,result}));assert.deepEqual(await answer,result);
  incoming=once(client,'message');answer=host.command('delta-resources',scope);[raw]=await incoming;
  const rejected=assert.rejects(answer,{code:'UNEXPECTED_RESPONSE'});client.send(JSON.stringify({type:'result',...scope,id:JSON.parse(raw.toString()).id,ok:true,result:{...result,account:'PRIVATE'}}));await rejected;
  const outstanding=assert.rejects(host.command('delta-resources',scope),{code:'BROWSER_CONNECTION_REQUIRED'});client.terminate();await outstanding;
 }finally{client.terminate();await host.close();}
});
test('stale peers release the connection and cancellation/port conflicts stay bounded',async()=>{
 const host=await createHost({...options,staleMs:60});const {client}=await hello(host.port);try{
  await assert.rejects(createHost({...options,port:host.port}),{code:'BRIDGE_PORT_BUSY'});
  await once(client,'close');assert.equal(host.connected(),false);
  const replacement=await hello(host.port);assert.equal(replacement.message.type,'ready');replacement.client.terminate();
  await new Promise(r=>setTimeout(r,20));const abort=new AbortController();const waiting=assert.rejects(host.waitForConnection(2000,abort.signal),{code:'CANCELLED'});abort.abort();await waiting;
 }finally{client.terminate();await host.close();}
});

test('a connected operation timeout is distinct from waiting for Chrome',async()=>{
 const host=await createHost({...options,timeoutMs:20});const {client}=await hello(host.port);
 try{await assert.rejects(host.command('delta-resources',scope),{code:'EXTENSION_OPERATION_TIMEOUT'});assert.equal(host.connected(),true);}
 finally{client.terminate();await host.close();}
});

test('probe dispatch uses its own policy, validates reduced results and distinguishes operation timeouts',async()=>{
 const policy=commandPolicy('probe-session');assert.equal(policy.timeoutMs,75000);
 assert.equal(commandPolicy('check').timeoutMs,55000);
 const host=await createHost({...options,operation:policy.require,result:policy.result,timeoutMs:40});
 const {client}=await hello(host.port);
 try{
  assert.throws(()=>host.command('delta-resources',scope),{code:'INVALID_INPUT'});
  const probe={authentication:'unverified',outcome:'device-step-required',stage:'authorization',status:200,providerState:'DEVICE_PROFILE_REQUIRED',durationMs:1};
  let incoming=once(client,'message');let answer=host.command('delta-session-probe',scope);let [raw]=await incoming;
  assert.equal(JSON.parse(raw.toString()).operation,'delta-session-probe');
  client.send(JSON.stringify({type:'result',...scope,id:JSON.parse(raw.toString()).id,ok:true,result:probe}));assert.deepEqual(await answer,probe);
  incoming=once(client,'message');answer=host.command('delta-session-probe',scope);[raw]=await incoming;
  const rejected=assert.rejects(answer,{code:'UNEXPECTED_RESPONSE'});
  client.send(JSON.stringify({type:'result',...scope,id:JSON.parse(raw.toString()).id,ok:true,result:{...probe,code:'SECRET'}}));await rejected;
  await assert.rejects(host.command('delta-session-probe',scope),{code:'EXTENSION_OPERATION_TIMEOUT'});
  assert.equal(host.connected(),true);
 }finally{client.terminate();await host.close();}
});

test('one generic connection routes A/B/A and rejects a response for another requested context',async()=>{
 const host=await createHost(options);const {client}=await hello(host.port);
 try{
  for(const profile of ['account_a','account_b','account_a']){
   const context={source:'delta',profile};const incoming=once(client,'message');const answer=host.command('delta-resources',context);
   const [raw]=await incoming;const command=JSON.parse(raw.toString());assert.equal(command.profile,profile);assert.equal(command.source,'delta');
   client.send(JSON.stringify({type:'result',id:command.id,...context,ok:true,result}));assert.deepEqual(await answer,result);
  }
  for(const wrong of [{source:'united',profile:'one'},{source:'delta',profile:'other'}]){
   const incoming=once(client,'message');const rejected=assert.rejects(host.command('delta-resources',scope),{code:'UNEXPECTED_RESPONSE'});
   const [raw]=await incoming;client.send(JSON.stringify({type:'result',id:JSON.parse(raw.toString()).id,...wrong,ok:true,result}));await rejected;
  }
  assert.throws(()=>host.command('delta-resources'),{code:'INVALID_INPUT'});
  assert.throws(()=>host.command('delta-resources',{source:'united',profile:'one'}),{code:'INVALID_INPUT'});
  const response=await fetch(`http://127.0.0.1:${host.port}/command`,{method:'POST',headers:{Authorization:'Bearer '+token},body:JSON.stringify({operation:'delta-resources',source:'delta',profile:123})});assert.equal(response.status,400);
 }finally{client.terminate();await host.close();}
});
test('legacy compatibility is pinned by local legacy state, never negotiated by the peer',async()=>{
 const old=legacyBinding('delta','one');const host=await createHost({...options,binding:old});
 const {client,message}=await hello(host.port,{...old});
 try{
  assert.equal(message.type,'ready');const incoming=once(client,'message');const answer=host.command('delta-resources');
  const [raw]=await incoming;const command=JSON.parse(raw.toString());assert.equal(command.profile,undefined);
  client.send(JSON.stringify({type:'result',id:command.id,ok:true,result}));assert.deepEqual(await answer,result);
 }finally{client.terminate();await host.close();}
 const current=await createHost(options);
 try{const peer=await hello(current.port,{...old});assert.equal(peer.message.code,'EXTENSION_RELOAD_REQUIRED');peer.client.terminate();assert.equal(current.connected(),false);}
 finally{await current.close();}
});
