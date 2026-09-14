import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {WebSocket} from 'ws';
import {createAccountHost} from '../../credential-worker/src/extension-host.js';
import {binding} from '../../browser-extension/src/protocol.js';

type Message=Record<string,any>;
function deferred(){let resolve!:(value:Message)=>void;const promise=new Promise<Message>(r=>{resolve=r;});return {promise,resolve};}
const proof={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)};
const check={action:'check',source:'delta',profile:'fixture',expected:proof} as const;
const recover=()=>({action:'recover',source:'delta',profile:'fixture',expected:proof,humanPolicy:'allow',credential:{username:'SYNTHETIC',password:'SYNTHETIC'}} as const);
const failure={status:'site-error',stage:'session',lastPageState:'site-error',passwordAttempted:false} as const;
const routedFailure={...failure,passwordSubmission:false,cleanup:'confirmed',human:'none'} as const;

// Only synthetic loopback WebSockets are used. No browser or native helper runs.
async function fixture(t:TestContext,routed=true){
 const reserve=net.createServer();
 await new Promise<void>((resolve,reject)=>{reserve.once('error',reject);reserve.listen(0,'127.0.0.1',resolve);});
 const port=(reserve.address() as net.AddressInfo).port;await new Promise<void>(resolve=>reserve.close(()=>resolve()));
 const connection={port,token:'c'.repeat(64),extensionId:'c'.repeat(32)};
 const host=await createAccountHost(connection,routed?{routed:true}:{}),command=deferred(),cancel=deferred();
 const ws=new WebSocket(`ws://127.0.0.1:${port}/browser`,{origin:'chrome-extension://'+connection.extensionId});ws.on('error',()=>{});
 ws.on('open',()=>ws.send(JSON.stringify({type:'hello',token:connection.token,...binding()})));
 ws.on('message',raw=>{const message=JSON.parse(raw.toString());if(message.type==='account-command')command.resolve(message);if(message.type==='account-cancel')cancel.resolve(message);});
 t.after(async()=>{ws.terminate();await host.close();});
 await host.wait(new AbortController().signal,2000);
 const reply=(request:Message,result:unknown,extra:Message={cleanupComplete:true})=>ws.send(JSON.stringify({type:'account-result',id:request.id,source:request.request.source,profile:request.request.profile,ok:true,result,...extra}));
 return {connection,host,ws,command,cancel,reply};
}

test('routed Chrome host requires exact positive cleanup metadata',{timeout:5000},async t=>{
 for(const cleanupComplete of [undefined,false,null,'true',[true]]){
  const f=await fixture(t),result=f.host.run(check,new AbortController().signal);
  const command=await f.command.promise;
  assert.deepEqual(Object.keys(command).sort(),['id','request','routingVersion','type']);assert.equal(command.routingVersion,1);
  f.reply(command,{status:'authenticated',verified:true},{cleanupComplete});
  await assert.rejects(result,{reason:'invalid-response'});
 }
});

test('routed Chrome host accepts the verified result after positive cleanup',{timeout:5000},async t=>{
 const f=await fixture(t),result=f.host.run(check,new AbortController().signal);
 const command=await f.command.promise;f.reply(command,{status:'authenticated',verified:true});
 assert.deepEqual(await result,{status:'authenticated',verified:true});
});

test('routed recovery refuses a legacy result while an ordinary legacy recovery remains compatible',{timeout:5000},async t=>{
 const routed=await fixture(t),rejected=routed.host.run(recover(),new AbortController().signal);
 routed.reply(await routed.command.promise,failure);await assert.rejects(rejected,{reason:'invalid-response'});
 const legacy=await fixture(t,false),{humanPolicy,...legacyRequest}=recover();
 const accepted=legacy.host.run(legacyRequest,new AbortController().signal),command=await legacy.command.promise;
 assert.equal(Object.hasOwn(command,'routingVersion'),false);
 legacy.reply(command,failure,{});assert.deepEqual(await accepted,failure);
});

test('routed host refuses final recovery metadata that erases observed human readiness',{timeout:5000},async t=>{
 const f=await fixture(t);let progress=0;
 const result=f.host.run(recover(),new AbortController().signal,1000,()=>{progress++;});
 const command=await f.command.promise;
 f.ws.send(JSON.stringify({type:'account-progress',id:command.id,source:'delta',profile:'fixture',event:'verification-ready'}));
 f.reply(command,routedFailure);await assert.rejects(result,{reason:'invalid-response'});assert.equal(progress,1);
});

test('routed host rejects another profile\'s progress before invoking readiness callback',{timeout:5000},async t=>{
 const f=await fixture(t);let progress=0;
 const result=f.host.run(recover(),new AbortController().signal,1000,()=>{progress++;});
 const command=await f.command.promise;
 f.ws.send(JSON.stringify({type:'account-progress',id:command.id,source:'delta',profile:'someone_else',event:'verification-ready'}));
 await assert.rejects(result,{reason:'invalid-response'});assert.equal(progress,0);
});

for(const trigger of ['abort','close','timeout'] as const)test('routed Chrome '+trigger+' retains its lease until positive cleanup acknowledgment',{timeout:5000},async t=>{
 const f=await fixture(t),controller=new AbortController();let settled=false,closeSettled=false,closing:Promise<void>|undefined;
 const result=f.host.run(check,controller.signal,trigger==='timeout'?25:null).then(()=>{settled=true;return 'unexpected-success';},error=>{settled=true;return error.reason;});
 const command=await f.command.promise;
 if(trigger==='abort')controller.abort();
 if(trigger==='close')closing=f.host.close().then(()=>{closeSettled=true;});
 const cancellation=await f.cancel.promise;
 assert.deepEqual(cancellation,{type:'account-cancel',id:command.id,source:'delta',profile:'fixture'});
 assert.equal(settled,false);assert.equal(closeSettled,false);
 let prepared=false;
 await assert.rejects(createAccountHost(f.connection,{routed:true,prepare:async()=>{prepared=true;}}),{reason:'busy'});assert.equal(prepared,false);
 f.reply(command,{status:'cancelled',stage:'identity',lastPageState:'unobserved'});
 assert.equal(await result,trigger==='timeout'?'timeout':'cancelled');
 await closing;await f.host.close();
 const next=await createAccountHost(f.connection,{routed:true});await next.close();
});

test('routed Chrome failed cleanup cannot become successful cancellation acknowledgment',{timeout:5000},async t=>{
 const f=await fixture(t),controller=new AbortController();
 const result=f.host.run(check,controller.signal,null).catch(error=>error.reason),command=await f.command.promise;
 controller.abort();await f.cancel.promise;
 f.reply(command,{status:'cancelled',stage:'identity',lastPageState:'unobserved'},{cleanupComplete:false});
 assert.equal(await result,'invalid-response');
});
