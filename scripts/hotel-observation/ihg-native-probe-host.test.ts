import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {EventEmitter} from 'node:events';
import {transform} from 'esbuild';
import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {validIhgSearchFormQuery} from '../../packages/browser-extension/src/hotel/ihg-search-page.js';
import {installationReplyMatches} from '../../packages/browser-extension/src/hotel/installation-protocol.js';
import {ihgNativeProbeVersion,validIhgNativeProbeResult,type IhgNativeProbeResult} from './ihg-native-probe-flow.js';

const compiled=await transform(fs.readFileSync(new URL('./ihg-native-probe-host.mts',import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'node20'});
const observed:IhgNativeProbeResult={kind:'hotel-ihg-native-probe-v7',mode:'native-query',autocomplete:null,directResults:null,listSurface:null,listSurfaceStep:null,entryDiagnostic:null,entrySamples:[],entrySamplesTruncated:false,source:'ihg',profile:'fixture',outcome:'observed',phase:'complete',elapsedMs:1,cleanupComplete:true,queryVerified:true,observedDocumentChanges:0,lastForm:null,entryState:null,resultState:null,resources:null,captures:[]};
// Run the actual host control flow with synthetic sockets/files/sessions. No
// localhost listener, private connection state, process signal or provider is used.
async function fixture(options:{missingBinding?:boolean;changedOnRead?:number;entry?:boolean;autocomplete?:boolean;direct?:boolean;surface?:boolean;extraQuery?:boolean}={}){
 const messages:Record<string,unknown>[]=[],writes:string[]=[],logs:string[]=[],timers=new Map<number,()=>void>();let nextTimer=0,random=0,reads=0,peers:Peers|undefined;
 class Socket extends EventEmitter {
  static OPEN=1;readyState=1;sent:Record<string,unknown>[]=[];
  send(text:string){const value=JSON.parse(text) as Record<string,unknown>;this.sent.push(value);messages.push(value);}
  terminate(){if(this.readyState!==3){this.readyState=3;this.emit('close');}}
 }
 class Peers extends EventEmitter {
  clients=new Set<Socket>();constructor(){super();peers=this;}
  close(callback:()=>void){callback();}
 }
 const server=Object.assign(new EventEmitter(),{listening:false,listen(_port:number,_host:string,callback:()=>void){this.listening=true;callback();},close(callback:()=>void){this.listening=false;callback();}});
 const process=Object.assign(new EventEmitter(),{env:{HOTEL_DEV_OBSERVATION:'1'},exitCode:0});
 const initial={connection:{port:32123,extensionId:'a'.repeat(32),token:'a'.repeat(64)},route:{transport:{profile:'fixture'}},binding:{installationId:'b'.repeat(64)}};
 const modules:Record<string,unknown>={
  'node:fs':{openSync:()=>1,writeSync:(_fd:number,value:string)=>writes.push(value),closeSync:()=>{}},
  'node:path':path,
  'node:http':{createServer:()=>server},
  'node:util':{parseArgs:()=>({values:{mode:options.entry?'entry-diagnostic':options.autocomplete?'autocomplete-diagnostic':options.direct?'direct-results-diagnostic':options.surface?'list-surface-diagnostic':'native-query',profile:'fixture','connection-source':'hilton','connection-profile':'fixture',...(!options.entry||options.extraQuery?{destination:'Miami','check-in':'2026-11-23','check-out':'2026-11-26',adults:'2'}:{}),output:path.resolve('synthetic-only.json')},tokens:[]})},
  'node:crypto':{randomBytes:(size:number)=>Buffer.alloc(size,++random),timingSafeEqual:(a:Buffer,b:Buffer)=>a.equals(b)},
  ws:{WebSocketServer:Peers,WebSocket:Socket},
  '../../packages/browser-extension/src/protocol.js':{exactKeys},
  '../../packages/browser-extension/src/hotel/ihg-search-page.js':{validIhgSearchFormQuery},
  '../../packages/hotel-harness/src/session.js':{Sessions:class{locked(_source:string,_profile:string,operation:(directory:string)=>unknown){return operation('/synthetic');}},validate:()=>{}},
  '../../packages/hotel-harness/src/ihg-browser-account.js':{readBoundIhgOrdinaryConnection:()=>{if(options.missingBinding)throw Error('Binding missing');reads++;return reads===options.changedOnRead?{...initial,binding:{installationId:'c'.repeat(64)}}:initial;}},
  '../../packages/browser-extension/src/hotel/installation-protocol.js':{installationReplyMatches},
  './ihg-native-probe-flow.js':{ihgNativeProbeVersion,validIhgNativeProbeResult},
 };
 const context=vm.createContext({module:{exports:{}},exports:{},require:(name:string)=>{if(!Object.hasOwn(modules,name))throw Error('Unexpected import: '+name);return modules[name];},process,Buffer,TextEncoder,console:{log:(value:string)=>logs.push(value),error:(value:string)=>logs.push(value)},setTimeout:(fn:()=>void)=>{const id=++nextTimer;timers.set(id,fn);return id;},clearTimeout:(id:number)=>timers.delete(id)});
 vm.runInContext(compiled.code,context);const flush=()=>new Promise<void>(resolve=>setImmediate(resolve));await flush();
 const peer=()=>{assert.ok(peers);const socket=new Socket();peers.clients.add(socket);peers.emit('connection',socket);return socket;};
 const send=(socket:Socket,value:unknown)=>socket.emit('message',Buffer.from(JSON.stringify(value)));
 const hello=(socket:Socket)=>send(socket,{type:'hotel-ihg-native-probe-hello',version:ihgNativeProbeVersion,token:initial.connection.token});
 const reply=(socket:Socket,installationId=initial.binding.installationId)=>{const challenge=socket.sent.find(value=>value.type==='hotel-installation');assert.ok(challenge);send(socket,{type:'hotel-installation',id:challenge.id,version:1,installationId});};
 const result=(socket:Socket,value:IhgNativeProbeResult=observed)=>{const run=socket.sent.find(value=>value.type==='probe-run');assert.ok(run);send(socket,{type:'probe-result',id:run.id,result:value});};
 const runs=()=>messages.filter(value=>value.type==='probe-run').length;
 return {messages,writes,logs,process,peer,send,hello,reply,result,runs,flush,server};
}

test('host requires the existing bound installation before exactly one diagnostic dispatch',async()=>{
 const f=await fixture(),a=f.peer();f.hello(a);assert.equal(f.runs(),0);f.reply(a);assert.equal(f.runs(),1);f.result(a);await f.flush();assert.equal(f.writes.length,1);assert.equal(JSON.parse(f.writes[0]!).outcome,'observed');
 const missing=await fixture({missingBinding:true});assert.equal(missing.server.listening,false);assert.equal(missing.runs(),0);assert.equal(missing.writes.length,0);
 const wrong=await fixture(),b=wrong.peer();wrong.hello(b);wrong.reply(b,'c'.repeat(64));await wrong.flush();assert.equal(wrong.runs(),0);assert.equal(wrong.writes.length,0);
});

test('terminal pre-dispatch cancellation, ambiguity and rejected installation cannot be revived in the same receive turn',async()=>{
 for(const scenario of ['cancel','second-peer','invalid-reply'] as const){
  const f=await fixture(),a=f.peer();f.hello(a);
  if(scenario==='cancel')f.process.emit('SIGINT');
  if(scenario==='second-peer')f.hello(f.peer());
  if(scenario==='invalid-reply')f.send(a,{type:'hotel-installation',id:'0'.repeat(32),version:1,installationId:'b'.repeat(64)});
  // No await: a second message in the same receive turn must not dispatch work
  // before the rejected result's finally block has closed the socket.
  f.reply(a);await f.flush();assert.equal(f.runs(),0,scenario);assert.equal(f.writes.length,0,scenario);
 }
});

test('authenticated heartbeat during installation does not consume or reject the challenge',async()=>{
 const f=await fixture(),a=f.peer();f.hello(a);f.send(a,{type:'probe-ping'});assert.equal(f.runs(),0);f.reply(a);assert.equal(f.runs(),1);f.result(a);await f.flush();assert.equal(f.writes.length,1);
});

test('cancellation remains sticky across result delivery and the await continuation before persistence',async()=>{
 for(const afterResult of [false,true]){
  const f=await fixture(),a=f.peer();f.hello(a);f.reply(a);
  if(afterResult)f.result(a);f.process.emit('SIGINT');if(!afterResult)f.result(a);
  await f.flush();assert.equal(f.runs(),1);assert.equal(f.writes.length,0,afterResult?'result then cancel':'cancel then result');assert.ok(f.logs.some(value=>/cancelled|timed out/i.test(value)));
 }
});

test('second authenticated peer after dispatch cancels and cannot publish an observed result',async()=>{
 const f=await fixture(),a=f.peer();f.hello(a);f.reply(a);f.hello(f.peer());f.result(a);await f.flush();assert.equal(f.runs(),1);assert.ok(f.messages.some(value=>value.type==='probe-cancel'));assert.equal(f.writes.length,0);assert.ok(f.logs.some(value=>value.includes('Ambiguous Hotels installation')));
});

test('connection snapshot change blocks dispatch or persistence at the corresponding boundary',async()=>{
 for(const changedOnRead of [2,3]){
  const f=await fixture({changedOnRead}),a=f.peer();f.hello(a);f.reply(a);
  if(changedOnRead===3)f.result(a);await f.flush();assert.equal(f.runs(),changedOnRead===2?0:1);assert.equal(f.writes.length,0);assert.ok(f.logs.some(value=>value.includes('connection changed')));
 }
});


test('entry CLI dispatch contains no query and rejects query flags and stale worker versions',async()=>{
 const f=await fixture({entry:true}),peer=f.peer();f.hello(peer);f.reply(peer);
 const run=f.messages.find(m=>m.type==='probe-run')!;assert.deepEqual(Object.keys(run).sort(),['id','mode','profile','source','type']);assert.equal(run.mode,'entry-diagnostic');
 f.result(peer,{...observed,mode:'entry-diagnostic',outcome:'entry-observed',queryVerified:false});await f.flush();assert.equal(f.writes.length,1);
 const invalid=await fixture({entry:true,extraQuery:true});assert.equal(invalid.server.listening,false);assert.equal(invalid.runs(),0);
 const stale=await fixture(),old=stale.peer();stale.send(old,{type:'hotel-ihg-native-probe-hello',version:1,token:'a'.repeat(64)});assert.equal(old.readyState,3);assert.equal(stale.runs(),0);stale.process.emit('SIGINT');await stale.flush();
});


test('autocomplete CLI dispatch is disjoint and preserves query only in the request',async()=>{
 const f=await fixture({autocomplete:true}),peer=f.peer();f.hello(peer);f.reply(peer);const run=f.messages.find(m=>m.type==='probe-run')!;assert.equal(run.mode,'autocomplete-diagnostic');assert.deepEqual(Object.keys(run).sort(),['id','mode','profile','query','source','type']);
 f.result(peer,{...observed,mode:'autocomplete-diagnostic',outcome:'form-unavailable',phase:'form',queryVerified:false});await f.flush();assert.equal(f.writes.length,1);assert.equal(JSON.parse(f.writes[0]!).query,undefined);
 const stale=await fixture(),old=stale.peer();stale.send(old,{type:'hotel-ihg-native-probe-hello',version:2,token:'a'.repeat(64)});assert.equal(old.readyState,3);stale.process.emit('SIGINT');await stale.flush();
});


test('direct-route CLI uses v7 and sends exactly one closed query request',async()=>{
 const f=await fixture({direct:true}),peer=f.peer();f.hello(peer);f.reply(peer);const run=f.messages.find(m=>m.type==='probe-run')!;assert.equal(run.mode,'direct-results-diagnostic');assert.deepEqual(Object.keys(run).sort(),['id','mode','profile','query','source','type']);f.result(peer,{...observed,mode:'direct-results-diagnostic',outcome:'context-changed',phase:'entry',queryVerified:false});await f.flush();assert.equal(f.writes.length,1);
 const stale=await fixture(),old=stale.peer();stale.send(old,{type:'hotel-ihg-native-probe-hello',version:6,token:'a'.repeat(64)});assert.equal(old.readyState,3);stale.process.emit('SIGINT');await stale.flush();
});

test('list-surface CLI is a distinct v7 request using the same closed query',async()=>{
 const f=await fixture({surface:true}),peer=f.peer();f.hello(peer);f.reply(peer);const run=f.messages.find(m=>m.type==='probe-run')!;assert.equal(run.mode,'list-surface-diagnostic');assert.deepEqual(Object.keys(run).sort(),['id','mode','profile','query','source','type']);f.result(peer,{...observed,mode:'list-surface-diagnostic',outcome:'context-changed',phase:'results',queryVerified:false});await f.flush();assert.equal(f.writes.length,1);
});
