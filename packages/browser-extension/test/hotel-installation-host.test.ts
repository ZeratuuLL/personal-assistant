import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import type {HotelHost} from '../src/hotel/host.js';
import {emptyIhgPriceResult,ihgPriceVersion,type IhgPriceRequest} from '../src/hotel/providers/ihg/protocol.js';
import {hotelCapabilities,hotelProtocolVersion,ihgAccountVersion,type HotelAccountRequest} from '../src/hotel/protocol.js';
import {hiltonRecoveryVersion} from '../src/hotel/recovery-protocol.js';
import {hotelFrameLimit,hotelOperations} from '../src/hotel/operations.js';

// The real host parser/state machine runs against in-memory socket/server doubles.
// No network listener, installed extension, browser, profile or helper is used.
const proof={salt:'b'.repeat(64),identityDigest:'c'.repeat(64)};
const request:HotelAccountRequest={source:'hilton',profile:'synthetic',action:'check',expected:proof};
const authenticated={status:'authenticated',proof,confirmation:null,loginObservation:{version:1,rows:[],truncated:false}};
const installationId='d'.repeat(64),token='a'.repeat(64);
const hello={type:'hello',token,version:hotelProtocolVersion,capabilities:hotelCapabilities};
const signal=()=>new AbortController().signal;
const settle=async()=>{for(let i=0;i<4;i++)await new Promise(resolve=>setImmediate(resolve));};
const denied=(promise:Promise<unknown>,reason:string)=>assert.rejects(promise,(error:any)=>error.reason===reason);
let bundle:Promise<string>|undefined;
async function fixture(options:{expectedInstallationId?:string;cleanupTimeoutMs?:number;probeTimeoutMs?:number;probeLivenessTimeoutMs?:number}={}){
 bundle??=build({entryPoints:['packages/browser-extension/src/hotel/host.ts'],bundle:true,write:false,platform:'node',format:'cjs',logLevel:'silent',plugins:[{name:'in-memory-transport',setup(builder){
  builder.onResolve({filter:/^(?:node:http|ws)$/},args=>({path:args.path,namespace:'fixture'}));
  builder.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:args.path==='ws'?'export const WebSocket=globalThis.transport.Socket;export const WebSocketServer=globalThis.transport.Peers;':'export default {createServer:globalThis.transport.createServer};',loader:'js'}));
 }}]}).then(result=>result.outputFiles[0]!.text);
 let peers:Peers;
 class Socket extends EventEmitter {
  static OPEN=1;readyState=1;sent:any[]=[];terminated=false;failNextSend=false;
  send(raw:string,callback?:(error?:Error)=>void){this.sent.push(JSON.parse(raw));const error=this.failNextSend?new Error('synthetic transport failure'):undefined;this.failNextSend=false;callback?.(error);}
  receive(value:unknown){this.emit('message',Buffer.from(JSON.stringify(value)));}
  terminate(){if(this.terminated)return;this.terminated=true;this.readyState=3;peers.clients.delete(this);this.emit('close');}
 }
 class Peers extends EventEmitter {clients=new Set<Socket>();constructor(){super();peers=this;}close(callback:()=>void){callback();}}
 const createServer=()=>Object.assign(new EventEmitter(),{listen(_port:number,_host:string,callback:()=>void){callback();},closeAllConnections(){},close(callback:()=>void){callback();}});
 const module={exports:{} as any};
 vm.runInNewContext(await bundle,{structuredClone,module,exports:module.exports,require:createRequire(import.meta.url),Buffer,process,AbortController,TextEncoder,TextDecoder,setTimeout,clearTimeout,transport:{Socket,Peers,createServer}});
 const host:HotelHost=await module.exports.createHotelHost({port:23456,token,extensionId:'a'.repeat(32)},options);
 const open=()=>{const socket=new Socket();peers.clients.add(socket);peers.emit('connection',socket);return socket;};
 const connect=()=>{const socket=open();socket.receive(hello);assert.deepEqual(socket.sent.shift(),{type:'ready'});return socket;};
 return {host,open,connect};
}
function reply(socket:{receive(value:unknown):void},command:any,result:unknown=authenticated,extra:Record<string,unknown>={}){
 socket.receive({type:'hotel-result',id:command.id,source:command.request.source,profile:command.request.profile,result,cleanupComplete:true,...extra});
}
// Hilton account commands negotiate the Hilton v14 capability once per live socket.
async function acceptHilton(socket:{receive(value:unknown):void;sent:any[]},version:number=hiltonRecoveryVersion){
 await settle();const probe=socket.sent.shift();assert.deepEqual(Object.keys(probe).sort(),['id','type']);assert.equal(probe.type,'hotel-hilton-recovery-version');
 socket.receive({...probe,version});await settle();
}
function answerInstallation(socket:{receive(value:unknown):void;sent:any[]},id=installationId){
 const probe=socket.sent.shift();assert.equal(probe.type,'hotel-installation');assert.match(probe.id,/^[a-f0-9]{32}$/);
 socket.receive({...probe,version:2,installationId:id});return probe;
}

test('explicit installation probe does not pin unpinned callers or dispatch provider commands',async t=>{
 const {host,connect}=await fixture();t.after(()=>host.close());const socket=connect();
 const pin=host.installation!(signal());answerInstallation(socket);assert.equal(await pin,installationId);assert.equal(socket.sent.length,0);
 const answer=host.run(request,signal());await acceptHilton(socket);const command=socket.sent.shift()!;assert.equal(command.type,'hotel-command');reply(socket,command);assert.deepEqual(JSON.parse(JSON.stringify(await answer)),authenticated);
});

test('expected installation is checked before every command and after reconnection',async t=>{
 const {host,connect}=await fixture({expectedInstallationId:installationId});t.after(()=>host.close());let socket=connect();
 for(let i=0;i<2;i++){
  // The Hilton capability is negotiated once on this socket (cached afterwards).
  const answer=host.run(request,signal());answerInstallation(socket);await settle();if(i===0)await acceptHilton(socket);const command=socket.sent.shift()!;assert.equal(command.type,'hotel-command');reply(socket,command);await answer;
 }
 socket.terminate();socket=connect();const answer=host.run(request,signal());void answer.catch(()=>{});answerInstallation(socket,'e'.repeat(64));await denied(answer,'connection-required');assert.equal(socket.sent.length,0);
});

test('each active transport kind excludes every contender and releases only after its own completion',async t=>{
 for(const active of ['operation','installation','capability'] as const)await t.test(active,async child=>{
  const {host,connect}=await fixture();child.after(()=>host.close());const socket=connect();
  const ready=host.prepareHiltonRecovery!(signal());await acceptHilton(socket);await ready;
  const start={operation:(s:AbortSignal)=>host.run(structuredClone(request),s),installation:(s:AbortSignal)=>host.installation!(s),capability:(s:AbortSignal)=>host.prepareIhgAccount!(s)};
  const controller=new AbortController(),answer=start[active](controller.signal);void answer.catch(()=>{});
  const first=socket.sent.shift();assert.ok(first);
  if(active==='operation'){
   controller.abort();assert.deepEqual(socket.sent.shift(),{type:'hotel-cancel',id:first.id});
  }
  for(const contender of Object.values(start))await denied(contender(signal()),'busy');
  assert.equal(socket.sent.length,0);
  if(active==='operation'){reply(socket,first);await denied(answer,'cancelled');}
  else{socket.receive({...first,version:active==='installation'?2:ihgAccountVersion,...(active==='installation'?{installationId}:{})});await answer;}
  const next=host.installation!(signal());controller.abort();assert.equal(socket.sent.length,1);
  answerInstallation(socket);assert.equal(await next,installationId);assert.equal(socket.sent.length,0);
 });
});

test('installation nonce, schema, ID and version mismatches cannot authorize a command',async t=>{
 for(const change of [{id:'f'.repeat(32)},{version:3},{installationId:'bad'},{extra:true}])await t.test(JSON.stringify(change),async child=>{
  const {host,connect}=await fixture({expectedInstallationId:installationId});child.after(()=>host.close());const socket=connect();const answer=host.run(request,signal());void answer.catch(()=>{});
  const probe=socket.sent.shift();socket.receive({...probe,version:2,installationId,...change});await denied(answer,'update-required');assert.equal(socket.sent.length,0);
 });
});

test('silent installation probes distinguish a live stale worker from an unresponsive transport',async t=>{
 for(const response of ['pong','none'] as const)await t.test(response,async child=>{
  const {host,connect}=await fixture({expectedInstallationId:installationId,probeTimeoutMs:5,probeLivenessTimeoutMs:10});child.after(()=>host.close());const socket=connect();
  const answer=host.run(request,signal());void answer.catch(()=>{});await new Promise(resolve=>setTimeout(resolve,8));
  assert.deepEqual(socket.sent.map(value=>value.type),['hotel-installation','ping']);
  if(response==='pong')socket.receive({type:'pong'});
  await denied(answer,response==='pong'?'update-required':'timeout');assert.equal(socket.sent.some(value=>value.type==='hotel-command'),false);
 });
});

test('installation acknowledgement distinguishes a current worker with slow storage from an old responsive worker',async t=>{
 const {host,connect}=await fixture({expectedInstallationId:installationId,probeTimeoutMs:5,probeLivenessTimeoutMs:10});t.after(()=>host.close());const socket=connect();
 const answer=host.run(request,signal());void answer.catch(()=>{});const probe=socket.sent.shift();socket.receive({type:'hotel-installation-ack',id:probe.id,version:2});
 await new Promise(resolve=>setTimeout(resolve,8));assert.deepEqual(socket.sent.shift(),{type:'ping'});socket.receive({type:'pong'});
 await denied(answer,'timeout');assert.equal(socket.sent.some(value=>value.type==='hotel-command'),false);
});

test('a late installation reply wins the liveness race, while send failure is a connection failure',async t=>{
 const {host,connect}=await fixture({probeTimeoutMs:5,probeLivenessTimeoutMs:20});t.after(()=>host.close());const socket=connect();
 const answer=host.installation!(signal());const probe=socket.sent.shift();await new Promise(resolve=>setTimeout(resolve,8));assert.deepEqual(socket.sent.shift(),{type:'ping'});
 socket.receive({...probe,version:2,installationId});assert.equal(await answer,installationId);
 socket.failNextSend=true;await denied(host.installation!(signal()),'connection-required');
 const pingFailure=host.installation!(signal());void pingFailure.catch(()=>{});socket.sent.shift();socket.failNextSend=true;await denied(pingFailure,'connection-required');
});

const ihgPriceRequest:IhgPriceRequest={source:'ihg',profile:'synthetic',action:'search-prices-v1',expected:proof,query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2,currency:'USD',payments:['cash']},maxDistanceKm:48.28032,name:null,brand:null};
test('IHG price probe liveness distinguishes stale, timed out, late, send-failed and disconnected transports',async t=>{
 for(const response of ['pong','none','late','send-error','ping-send-error','disconnect'] as const)await t.test(response,async child=>{
  const {host,connect}=await fixture({probeTimeoutMs:5,probeLivenessTimeoutMs:12});child.after(()=>host.close());const socket=connect();
  if(response==='send-error')socket.failNextSend=true;
  const answer=host.ihgPrices!(ihgPriceRequest,signal());void answer.catch(()=>{});const probe=socket.sent.shift();
  if(response==='send-error'){await denied(answer,'connection-required');return;}
  if(response==='disconnect'){socket.terminate();await denied(answer,'connection-required');return;}
  if(response==='ping-send-error')socket.failNextSend=true;
  await new Promise(resolve=>setTimeout(resolve,8));assert.deepEqual(socket.sent.shift(),{type:'ping'});
  if(response==='ping-send-error'){await denied(answer,'connection-required');return;}
  if(response==='pong')socket.receive({type:'pong'});
  if(response==='late'){
   socket.receive({...probe,version:ihgPriceVersion});await settle();const command=socket.sent.shift();assert.equal(command.type,'hotel-command');
   reply(socket,command,emptyIhgPriceResult(ihgPriceRequest,'permission-required','initialization'));assert.equal((await answer as any).status,'permission-required');return;
  }
  await denied(answer,response==='pong'?'update-required':'timeout');assert.equal(socket.sent.some(value=>value.type==='hotel-command'),false);
 });
});

test('invalid pins and invalid requests fail without transport or provider commands',async t=>{
 await denied(fixture({expectedInstallationId:'bad'}),'invalid-response');
 const {host,connect}=await fixture({expectedInstallationId:installationId});t.after(()=>host.close());const socket=connect();
 await denied(host.installation!(signal(),'bad'),'invalid-response');await denied(host.run({...request,profile:'../bad'},signal()),'invalid-response');assert.equal(socket.sent.length,0);
});

test('authenticated duplicate cancels the active operation, never accepts its success and poisons the host',async t=>{
 const {host,connect,open}=await fixture({cleanupTimeoutMs:100});t.after(()=>host.close());const socket=connect();
 const answer=host.run(request,signal());void answer.catch(()=>{});await acceptHilton(socket);const command=socket.sent.shift();let settled=false;void answer.finally(()=>{settled=true;}).catch(()=>{});
 const duplicate=open();duplicate.receive(hello);assert.equal(duplicate.terminated,true);
 assert.deepEqual(socket.sent.shift(),{type:'hotel-cancel',id:command.id});await settle();assert.equal(settled,false);
 reply(socket,command);await denied(answer,'busy');await denied(host.wait(signal()),'busy');await denied(host.run(request,signal()),'busy');await denied(host.installation!(signal()),'busy');
 socket.terminate();const replacement=open();replacement.receive(hello);assert.equal(replacement.terminated,true);assert.deepEqual(replacement.sent,[]);
});

test('duplicate without cleanup acknowledgement fails within the cleanup bound',async t=>{
 const {host,connect,open}=await fixture({cleanupTimeoutMs:10});t.after(()=>host.close());const socket=connect();
 const answer=host.run(request,signal());void answer.catch(()=>{});await acceptHilton(socket);open().receive(hello);await denied(answer,'cleanup-failed');assert.equal(socket.terminated,true);
});

test('wrong-token peers cannot poison the selected installation',async t=>{
 const {host,connect,open}=await fixture();t.after(()=>host.close());const socket=connect();
 open().receive({...hello,token:'e'.repeat(64)});const answer=host.run(request,signal());await acceptHilton(socket);reply(socket,socket.sent.shift());await answer;
});

test('probe cancellation, disconnect and duplicate peers never dispatch a provider command',async t=>{
 for(const kind of ['installation','ihg'] as const)for(const action of ['abort','close','disconnect','duplicate'] as const)await t.test(kind+'/'+action,async child=>{
  const {host,connect,open}=await fixture();child.after(()=>host.close());const socket=connect(),controller=new AbortController();
  const answer=kind==='installation'?host.installation!(controller.signal):host.run({...request,source:'ihg'} as HotelAccountRequest,controller.signal);void answer.catch(()=>{});
  assert.equal(socket.sent.length,1);
  if(action==='abort')controller.abort();else if(action==='close')await host.close();else if(action==='disconnect')socket.terminate();else open().receive(hello);
  await denied(answer,action==='duplicate'?'busy':action==='disconnect'?'connection-required':'cancelled');
  assert.equal(socket.sent.some(value=>value.type==='hotel-command'),false);
 });
});

test('pinned recovery never includes credentials in its probe and scrubs a rejected request',async t=>{
 const {host,connect}=await fixture({expectedInstallationId:installationId});t.after(()=>host.close());const socket=connect();
 const recovery={source:'hilton' as const,profile:'synthetic',action:'recover' as const,expected:proof,credential:{username:'synthetic-user',password:'synthetic-secret'},automaticTimeoutMs:1000};
 const answer=host.recover(recovery,signal());void answer.catch(()=>{});
 assert.doesNotMatch(JSON.stringify(socket.sent),/synthetic-user|synthetic-secret/);
 answerInstallation(socket,'f'.repeat(64));await denied(answer,'connection-required');assert.deepEqual(recovery.credential,{username:'',password:''});assert.equal(socket.sent.length,0);
});

test('pinned recovery serializes credentials only after a matching installation probe, then clears originals',async t=>{
 const {host,connect}=await fixture({expectedInstallationId:installationId});t.after(()=>host.close());const socket=connect();
 const credential={username:'synthetic-user',password:'synthetic-secret'};
 const recovery={source:'hilton' as const,profile:'synthetic',action:'recover' as const,expected:proof,credential:{...credential},automaticTimeoutMs:5000};
 const answer=host.recover(recovery,signal());void answer.catch(()=>{});
 assert.equal(socket.sent.length,1);assert.doesNotMatch(JSON.stringify(socket.sent),/synthetic-user|synthetic-secret/);
 assert.deepEqual(recovery.credential,credential,'credentials remain available until the transport probe finishes');
 answerInstallation(socket);await settle();
 // Hilton recovery v12 then negotiates its own credential-free probe.
 const probe=socket.sent.shift()!;assert.deepEqual(Object.keys(probe).sort(),['id','type']);assert.equal(probe.type,'hotel-hilton-recovery-version');
 assert.deepEqual(recovery.credential,credential,'credentials remain available until the recovery probe finishes');
 socket.receive({...probe,version:hiltonRecoveryVersion});await settle();const command=socket.sent.shift()!;
 assert.equal(command.type,'hotel-command');assert.deepEqual(command.request.credential,credential);
 assert.deepEqual(recovery.credential,{username:'',password:''},'originals clear immediately after synchronous serialization');
 reply(socket,command,{status:'authenticated',proof,passwordSubmission:true,human:'none'});assert.equal((await answer).status,'authenticated');
});

test('IHG account capability is probed before dispatch and stale versions fail without commands',async t=>{
 for(const version of [0,ihgAccountVersion])await t.test(String(version),async child=>{
  const {host,connect}=await fixture();child.after(()=>host.close());const socket=connect();const ihg={...request,source:'ihg'} as HotelAccountRequest;
  const answer=host.run(ihg,signal());void answer.catch(()=>{});const probe=socket.sent.shift();assert.equal(probe.type,'hotel-ihg-account-version');socket.receive({...probe,version});await settle();
  if(version!==ihgAccountVersion){await denied(answer,'update-required');assert.equal(socket.sent.length,0);}else{reply(socket,socket.sent.shift(),{status:'signed-out'});assert.deepEqual(JSON.parse(JSON.stringify(await answer)),{status:'signed-out'});}
 });
});

test('only IHG non-success account outcomes may acknowledge a retained human tab',async t=>{
 for(const source of ['ihg','hilton'] as const)for(const status of ['site-changed','authenticated','cleanup-failed'] as const)await t.test(source+'/'+status,async child=>{
  const {host,connect}=await fixture();child.after(()=>host.close());const socket=connect(),scoped={...request,source} as HotelAccountRequest;
  const answer=host.run(scoped,signal());void answer.catch(()=>{});
  if(source==='ihg'){const probe=socket.sent.shift();socket.receive({...probe,version:ihgAccountVersion});await settle();}else await acceptHilton(socket);
  const outcome=status==='authenticated'?authenticated:{status};reply(socket,socket.sent.shift(),outcome,{cleanupComplete:false,humanTabRetained:true});
  if(source==='ihg'&&status==='site-changed')assert.deepEqual(JSON.parse(JSON.stringify(await answer)),outcome);else await denied(answer,'invalid-response');
 });
});

test('invalid runtime inputs are rejected before cloning or probes, including uncloneable extra fields',async t=>{
 const {host,connect}=await fixture();t.after(()=>host.close());const socket=connect();
 for(const value of [null,undefined,1,'request',true,[],{...request,unexpected(){}}])for(const method of [host.run,host.recover,host.search,host.ihgPrices!,host.marriottPublicPrices,host.marriottAccountProof!]){
  await denied(method(value as never,signal()),'invalid-response');
  assert.equal(socket.sent.length,0);
 }
});

test('caller mutations during installation and capability probes cannot change the dispatched account or recovery',async t=>{
 for(const recovery of [false,true])await t.test(recovery?'recovery':'account',async child=>{
  const {host,connect}=await fixture({expectedInstallationId:installationId});child.after(()=>host.close());const socket=connect();
  const input=recovery?{source:'hilton' as const,profile:'synthetic',action:'recover' as const,expected:{...proof},credential:{username:'original-user',password:'original-secret'},automaticTimeoutMs:5000}:structuredClone(request);
  const original=structuredClone(input),oldCredential='credential' in input?input.credential:undefined;
  const answer=recovery?host.recover(input as never,signal()):host.run(input as never,signal());
  input.profile='changed';if('expected' in input)input.expected.identityDigest='f'.repeat(64);
  if('credential' in input)input.credential={username:'replacement-user',password:'replacement-secret'};
  answerInstallation(socket);await acceptHilton(socket);const command=socket.sent.shift();
  assert.equal(command.request.profile,original.profile);assert.deepEqual(command.request.expected,proof);
  if(recovery){
   assert.deepEqual(command.request.credential,(original as {credential:unknown}).credential);
   assert.deepEqual(oldCredential,{username:'',password:''});assert.deepEqual((input as {credential:unknown}).credential,{username:'',password:''});
  }
  reply(socket,command,recovery?{status:'authenticated',proof,passwordSubmission:true,human:'none'}:authenticated);
  await answer;
 });
});

test('price and public proof inputs are captured before their asynchronous version probes',async t=>{
 const {marriottPublicPriceVersion,emptyMarriottPublicPrices}=await import('../src/hotel/providers/marriott/protocol.js');
 const {marriottAccountProofVersion,emptyMarriottAccountProof}=await import('../src/hotel/providers/marriott/account-protocol.js');
 const cases=[
  {input:structuredClone(ihgPriceRequest),start:(host:HotelHost,input:any)=>host.ihgPrices!(input,signal()),version:ihgPriceVersion,result:(input:any)=>emptyIhgPriceResult(input,'site-changed')},
  {input:{source:'marriott',profile:'synthetic',action:'search-public-prices-v1',query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},maxDistanceKm:48.28032,name:null,brand:null},start:(host:HotelHost,input:any)=>host.marriottPublicPrices(input,signal()),version:marriottPublicPriceVersion,result:(input:any)=>emptyMarriottPublicPrices(input,'site-changed')},
  {input:{source:'marriott',profile:'synthetic',action:'read-marriott-account-proof-v1',salt:proof.salt},start:(host:HotelHost,input:any)=>host.marriottAccountProof!(input,signal()),version:marriottAccountProofVersion,result:(input:any)=>emptyMarriottAccountProof(input,'signed-out')},
 ];
 for(const row of cases)await t.test(row.input.action,async child=>{
  const {host,connect}=await fixture();child.after(()=>host.close());const socket=connect(),before=structuredClone(row.input),answer=row.start(host,row.input);
  row.input.profile='changed';if(row.input.query)row.input.query.destination='Different city';if('salt' in row.input&&row.input.salt)row.input.salt='f'.repeat(64);
  const probe=socket.sent.shift();socket.receive({...probe,version:row.version});await settle();const command=socket.sent.shift();
  const {budgetMs,...sent}=command.request;assert.deepEqual(sent,before);reply(socket,command,row.result(command.request));await answer;
 });
});

test('ordinary raw-frame ceilings apply before ping handling for idle and every operation kind',async t=>{
 const {hotelVersionProbes}=await import('../src/hotel/version-probes.js');
 const publicRequest={source:'marriott' as const,profile:'synthetic',action:'search-public-prices-v1' as const,query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},maxDistanceKm:48.28032,name:null,brand:null};
 const rows=[
  {name:'idle global',limit:hotelFrameLimit,start:undefined},
  {name:'account global',limit:hotelFrameLimit,start:(host:HotelHost)=>host.run(structuredClone(request),signal())},
  {name:'IHG non-result frame',limit:hotelFrameLimit,start:(host:HotelHost)=>host.ihgPrices!(structuredClone(ihgPriceRequest),signal())},
  {name:'Marriott prices no slack',limit:128*1024,start:(host:HotelHost)=>host.marriottPublicPrices(publicRequest,signal())},
  {name:'Marriott proof 4096 slack',limit:8192+4096,start:(host:HotelHost)=>host.marriottAccountProof!({source:'marriott',profile:'synthetic',action:'read-marriott-account-proof-v1',salt:proof.salt},signal())},
 ];
 for(const row of rows)await t.test(row.name,async child=>{
  const {host,connect}=await fixture();child.after(()=>host.close());const socket=connect(),answer=row.start?.(host);void answer?.catch(()=>{});
  if(answer){
   await settle();let sent=socket.sent.shift();
   while(sent.type!=='hotel-command'){
    const version=Object.values(hotelVersionProbes).find(probe=>probe.type===sent.type)!.version;
    socket.receive({...sent,version});await settle();sent=socket.sent.shift();
   }
  }
  socket.emit('message',Buffer.from('{"type":"ping"}'.padEnd(row.limit,' ')));
  assert.deepEqual(socket.sent.shift(),{type:'pong'});assert.equal(socket.terminated,false);
  socket.emit('message',Buffer.from('{"type":"ping"}'.padEnd(row.limit+1,' ')));
  if(answer)await denied(answer,'invalid-response');assert.equal(socket.terminated,true);assert.equal(socket.sent.length,0);
 });
});

test('only the matching authenticated IHG price-result envelope receives the aggregate allowance',async()=>{
 const aggregateLimit=hotelOperations['ihg-prices'].frameLimit;
 {
  const {host,open}=await fixture(),socket=open();
  socket.emit('message',Buffer.from(JSON.stringify(hello).padEnd(hotelFrameLimit+1,' ')));
  assert.equal(socket.terminated,true,'pre-auth hello retains the ordinary ceiling');await host.close();
 }
 {
  const {host,connect}=await fixture(),socket=connect(),answer=host.ihgPrices!(structuredClone(ihgPriceRequest),signal());
  await settle();const probe=socket.sent.shift();socket.receive({...probe,version:ihgPriceVersion});await settle();const command=socket.sent.shift();
  const message={type:'hotel-result',id:command.id,source:'ihg',profile:'synthetic',result:emptyIhgPriceResult(ihgPriceRequest,'permission-required','initialization'),cleanupComplete:true};
  socket.emit('message',Buffer.from(JSON.stringify(message).padEnd(hotelFrameLimit+1,' ')));
  assert.equal((await answer as any).status,'permission-required');assert.equal(socket.terminated,false);await host.close();
 }
 {
  const {host,connect}=await fixture(),socket=connect(),answer=host.ihgPrices!(structuredClone(ihgPriceRequest),signal());void answer.catch(()=>{});
  await settle();const probe=socket.sent.shift();socket.receive({...probe,version:ihgPriceVersion});await settle();const command=socket.sent.shift();
  const message={type:'hotel-result',id:command.id,source:'ihg',profile:'synthetic',result:emptyIhgPriceResult(ihgPriceRequest,'permission-required','initialization'),cleanupComplete:true};
  socket.emit('message',Buffer.from(JSON.stringify(message).padEnd(aggregateLimit+1,' ')));
  await denied(answer,'invalid-response');assert.equal(socket.terminated,true);await host.close();
 }
});
