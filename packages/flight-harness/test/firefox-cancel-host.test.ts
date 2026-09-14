import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {WebSocket} from 'ws';
import {createAccountHost} from '../../credential-worker/src/extension-host.js';
import {binding} from '../../browser-extension/src/protocol.js';
import {firefoxModeCapability} from '../../browser-extension/src/firefox-mode.js';
function deferred(){let resolve!:(value:any)=>void;const promise=new Promise<any>(r=>{resolve=r;});return {promise,resolve};}
const request={action:'check',source:'delta',profile:'fixture',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)}} as const;

async function fixture(t:TestContext){
 const reserve=net.createServer();await new Promise<void>((resolve,reject)=>{reserve.once('error',reject);reserve.listen(0,'127.0.0.1',resolve);});
 const port=(reserve.address() as net.AddressInfo).port;await new Promise(r=>reserve.close(r));
 const connection={port,token:'a'.repeat(64),extensionId:'a'.repeat(32),origin:'moz-extension://11111111-2222-3333-4444-555555555555'};
 const host=await createAccountHost(connection,{firefoxMode:'headed'}),command=deferred(),cancel=deferred();
 const ws=new WebSocket(`ws://127.0.0.1:${port}/browser`,{origin:connection.origin});ws.on('error',()=>{});
 ws.on('open',()=>ws.send(JSON.stringify({type:'hello',token:connection.token,...binding(),capabilities:[...binding().capabilities,firefoxModeCapability]})));
 ws.on('message',raw=>{const m=JSON.parse(raw.toString());if(m.type==='account-command')command.resolve(m);if(m.type==='account-cancel')cancel.resolve(m);});
 t.after(async()=>{ws.terminate();await host.close();});
 await host.wait(new AbortController().signal,2000);
 return {connection,host,command,cancel,ws};
}
for(const trigger of ['abort','close','timeout'])test(`Firefox ${trigger} keeps the exclusive lease until final cleanup response`,{timeout:5000},async t=>{
 const f=await fixture(t),controller=new AbortController();let settled=false,closeSettled=false,closePromise:Promise<void>|undefined;
 const outcome=f.host.run(request,controller.signal,trigger==='timeout'?25:null).then(()=>{settled=true;return 'unexpected-success';},e=>{settled=true;return e.reason;});
 const command=await f.command.promise;
 if(trigger==='abort')controller.abort();
 if(trigger==='close')closePromise=f.host.close().then(()=>{closeSettled=true;});
 const cancel=await f.cancel.promise;
 assert.equal(cancel.id,command.id);assert.equal(cancel.runtimeMode,'headed');assert.equal(cancel.source,'delta');assert.equal(cancel.profile,'fixture');
 assert.equal(settled,false);assert.equal(closeSettled,false);
 let secondPrepared=false;
 await assert.rejects(createAccountHost(f.connection,{firefoxMode:'headless',prepare:async()=>{secondPrepared=true;}}),{reason:'busy'});
 assert.equal(secondPrepared,false);
 f.ws.send(JSON.stringify({type:'account-result',id:command.id,source:'delta',profile:'fixture',ok:true,cleanupComplete:true,result:{status:'cancelled',stage:'identity',lastPageState:'unobserved'}}));
 assert.equal(await outcome,trigger==='timeout'?'timeout':'cancelled');
 await closePromise;await f.host.close();
 const next=await createAccountHost(f.connection,{firefoxMode:'headless',prepare:async()=>{secondPrepared=true;}});await next.close();assert.equal(secondPrepared,true);
});

for(const ok of [true,false])test(`failed cleanup (ok=${ok}) is not reported as completed cancellation`,{timeout:5000},async t=>{
 const f=await fixture(t),controller=new AbortController();
 const outcome=f.host.run(request,controller.signal,null).then(()=> 'unexpected-success',e=>e.reason);
 const command=await f.command.promise;controller.abort();await f.cancel.promise;
 f.ws.send(JSON.stringify({type:'account-result',id:command.id,source:'delta',profile:'fixture',ok,cleanupComplete:false,...(ok?{result:{status:'browser-required',stage:'identity',lastPageState:'unobserved'}}:{})}));
 assert.equal(await outcome,'invalid-response','unverified owned-tab cleanup must remain an error regardless of operation result');
});

for(const reason of ['no-ack','disconnect'])test(`unacknowledged cleanup invalidates runtime reuse: ${reason}`,async t=>{
 const f=await fixture(t);await f.host.close();f.ws.terminate();
 let invalidated=0;
 const host=await createAccountHost(f.connection,{firefoxMode:'headed',cleanupTimeoutMs:20,onUncleanDisconnect:()=>{invalidated++;}});
 const ws=new WebSocket(`ws://127.0.0.1:${f.connection.port}/browser`,{origin:f.connection.origin});ws.on('error',()=>{});
 ws.on('open',()=>ws.send(JSON.stringify({type:'hello',token:f.connection.token,...binding(),capabilities:[...binding().capabilities,firefoxModeCapability]})));
 const sent=deferred();ws.on('message',raw=>{const m=JSON.parse(raw.toString());if(m.type==='account-command')sent.resolve(m);});
 try{
  const c=new AbortController();await host.wait(c.signal,2000);
  const outcome=host.run(request,c.signal,null).catch(e=>e.reason);await sent.promise;
  if(reason==='disconnect')ws.terminate();else c.abort();
  assert.equal(await outcome,'connection-required');assert.equal(invalidated,1);
 }finally{ws.terminate();await host.close();}
});
