
import {ihgPriceResultMatchesRequest,ihgPriceVersion} from '../src/hotel/providers/ihg/protocol.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import {webcrypto} from 'node:crypto';
import {build} from 'esbuild';
import {hotelProtocolVersion,hotelCapabilities} from '../src/hotel/protocol.js';
import {marriottPublicPriceVersion} from '../src/hotel/providers/marriott/protocol.js';
import {connectorRelease} from '../src/hotel/connector/runtime/hello.js';

test('r4 actual bundled worker discards invalid public flow diagnostics in its match-failure replacement',async()=>{
 const bundle=await build({entryPoints:['packages/browser-extension/src/hotel/worker.ts'],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent',plugins:[{name:'invalid-public-flow',setup(builder){builder.onLoad({filter:/providers\/marriott\/search\.ts$/},()=>({contents:`export async function performMarriottPublicPriceSearch(r){return {cleanupComplete:true,result:{kind:'marriott-public-prices-v1',source:r.source,profile:r.profile,query:r.query,status:'timeout',resolvedDestination:null,choices:[],page:null,diagnostic:{stage:'unsafe-private-location'}}}}`,loader:'ts'}));}}]});
 const sent:any[]=[],sockets:any[]=[],event={addListener(){},removeListener(){}};
 class Socket{static OPEN=1;readyState=1;onopen?:()=>void;onmessage?:(e:{data:string})=>void;constructor(){sockets.push(this);}send(raw:string){sent.push(JSON.parse(raw));}}
 const context=vm.createContext({structuredClone,crypto:webcrypto,URL,URLSearchParams,TextEncoder,AbortController,Date,Promise,setTimeout,clearTimeout,setInterval:()=>0,clearInterval(){},WebSocket:Socket,importScripts(){},BRIDGE:{url:'ws://127.0.0.1:23456/browser',token:'a'.repeat(64)},chrome:{action:{setBadgeText:async()=>{}},alarms:{get:async()=>true,onAlarm:event},runtime:{onInstalled:event,onStartup:event,onMessage:event}}});vm.runInContext(bundle.outputFiles[0]!.text,context);for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));const socket=sockets[0]!;socket.onopen!();sent.shift();socket.onmessage!({data:JSON.stringify({type:'ready'})});socket.onmessage!({data:JSON.stringify({type:'hotel-command',id:'3'.repeat(32),request:{source:'marriott',profile:'synthetic',action:'search-public-prices-v1',query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},maxDistanceKm:48.28032,name:null,brand:null}})});for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));const reply=sent.shift();assert.equal(reply.type,'hotel-result');assert.equal(reply.result.status,'site-changed');assert.equal(reply.result.diagnostic,null);assert.equal(reply.cleanupComplete,true);assert.doesNotMatch(JSON.stringify(reply),/unsafe-private-location/);
});

test('startup connects despite offscreen failure and serializes overlapping creation',async()=>{
 const bundle=await build({entryPoints:['packages/browser-extension/src/hotel/worker.ts'],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});
 for(const fail of [false,true]){
  const callbacks:(()=>void)[]=[],event={addListener(){},removeListener(){}};
  let creates=0,sockets=0,release!:()=>void;
  const barrier=new Promise<void>(resolve=>{release=resolve;});
  class Socket {static OPEN=1;static CONNECTING=0;readyState=0;constructor(){sockets++;}}
  const context=vm.createContext({structuredClone,crypto:webcrypto,URL,URLSearchParams,TextEncoder,AbortController,Date,Promise,setTimeout,clearTimeout,setInterval:()=>0,clearInterval(){},WebSocket:Socket,importScripts(){},BRIDGE:{url:'ws://127.0.0.1:23456/browser',token:'a'.repeat(64)},chrome:{
   action:{setBadgeText:async()=>{}},alarms:{get:async()=>true,onAlarm:event},
   runtime:{id:'synthetic',getURL:(p:string)=>'chrome-extension://synthetic/'+p,getContexts:async()=>{await barrier;return [];},onInstalled:{addListener:(cb:()=>void)=>callbacks.push(cb)},onStartup:{addListener:(cb:()=>void)=>callbacks.push(cb)},onMessage:event},
   offscreen:{createDocument:async()=>{creates++;if(fail)throw Error('offscreen unavailable');}},
  }});
  vm.runInContext(bundle.outputFiles[0]!.text,context);
  callbacks.forEach(cb=>cb());
  for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sockets,1,'connection must not wait for offscreen creation');
  release();
  for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(creates,1,'concurrent activation shares context lookup and creation');
  assert.equal(sockets,1);
 }
});

test('released hotel handshake exposes exactly the supported account and price capabilities',()=>{
 assert.equal(hotelProtocolVersion,22);
 assert.equal(marriottPublicPriceVersion,39);
 const manifest=JSON.parse(fs.readFileSync(new URL('../manifest.hotel.json',import.meta.url),'utf8'));
 assert.equal(manifest.version,connectorRelease);
 assert.deepEqual(hotelCapabilities,['hotel-account-v9','hotel-prices-v3','hotel-hilton-recovery-v11']);
});

test('bundled worker preserves operation-specific busy, catch and invalid-result replacements after recovery scrubbing',async()=>{
 const ts=await import('typescript');
 const names:Record<string,string>={'flow.ts':'performHotelAccount','providers/hilton/search.ts':'performHiltonPriceSearch','providers/ihg/search.ts':'performIhgPriceSearch','providers/marriott/search.ts':'performMarriottPublicPriceSearch','providers/marriott/account.ts':'performMarriottAccountProof','providers/hilton/recovery.ts':'performHiltonRecovery','providers/ihg/recovery.ts':'performIhgRecovery','providers/marriott/recovery.ts':'performMarriottRecovery'};
 const bundle=await build({entryPoints:['packages/browser-extension/src/hotel/worker.ts'],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent',plugins:[{name:'scripted-operation-outcomes',setup(builder){
  builder.onLoad({filter:/hotel\/(?:flow|providers\/(?:hilton|ihg|marriott)\/(?:search|account|recovery))\.ts$/},args=>{
   const key=args.path.split('/hotel/')[1]!,name=names[key];if(!name)return;
   const source=fs.readFileSync(args.path,'utf8'),tree=ts.createSourceFile(args.path,source,ts.ScriptTarget.Latest,true);
   const declaration=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name)!;
   return {contents:source.slice(0,declaration.getStart(tree))+`export async function ${name}(request){return globalThis.scripted(${JSON.stringify(key)},request);}`+source.slice(declaration.end),loader:'ts'};
  });
 }}]});
 const proof={salt:'b'.repeat(64),identityDigest:'c'.repeat(64)},profile='synthetic';
 const query={destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2};
 const price={profile,action:'search-prices-v2',expected:proof,maxDistanceKm:48.28032,name:null,brand:null};
 const ihgPrice={profile,action:'search-prices-v2',expected:proof,name:null,brand:null};
 const credential={username:'synthetic-user',password:'synthetic-secret'};
 const cases=[
  {name:'account',request:{source:'hilton',profile,action:'check',expected:proof},busy:'browser-required',caught:'site-changed',invalid:'PRIVATE_INVALID'},
  {name:'Hilton prices',request:{...price,source:'hilton',query:{destination:query.destination,checkIn:query.checkIn,checkOut:query.checkOut,occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash']}},busy:'browser-required',caught:'site-changed',invalid:'site-changed'},
  {name:'IHG prices',request:{...ihgPrice,source:'ihg',maxDistanceKm:48.28032,query:{...query,currency:'USD',payments:['cash']}},busy:'browser-required',caught:'cleanup-failed',invalid:'site-changed'},
  {name:'Marriott prices',request:{source:'marriott',profile,action:'search-public-prices-v1',query,maxDistanceKm:48.28032,name:null,brand:null},busy:'browser-required',caught:'site-changed',invalid:'site-changed'},
  {name:'Marriott proof',request:{source:'marriott',profile,action:'read-marriott-account-proof-v1',salt:proof.salt,budgetMs:20000},busy:'cleanup-failed',caught:'cleanup-failed',invalid:'invalid-response'},
  ...(['hilton','ihg','marriott'] as const).map(source=>({name:source+' recovery',request:{source,profile,action:'recover',...(source==='marriott'?{salt:proof.salt}:{expected:proof}),credential:{...credential},automaticTimeoutMs:5000},busy:'browser-required',caught:'site-changed',invalid:'site-changed'})),
  {name:'Marriott manual',request:{source:'marriott',profile,action:'manual',salt:proof.salt,automaticTimeoutMs:5000},busy:'browser-required',caught:'site-changed',invalid:'site-changed'},
 ];
 for(const row of cases)for(const mode of ['busy','catch','invalid'] as const){
  const sent:any[]=[],sockets:any[]=[],seen:any[]=[],event={addListener(){},removeListener(){}};let release!:()=>void;
  class Socket{static OPEN=1;readyState=1;onopen?:()=>void;onmessage?:(event:{data:string})=>void;constructor(){sockets.push(this);}send(raw:string){sent.push(JSON.parse(raw));}}
  const scripted=async(key:string,request:any)=>{
   seen.push(request);
   if(request.credential){request.credential.username='';request.credential.password='';}
   if(mode==='catch')throw Error('PRIVATE_EXCEPTION');
   if(mode==='busy')await new Promise<void>(resolve=>{release=resolve;});
   const result={status:'PRIVATE_INVALID',cleanupComplete:true};return key==='providers/marriott/account.ts'?result:{result,cleanupComplete:true};
  };
  const context=vm.createContext({structuredClone,scripted,crypto:webcrypto,URL,URLSearchParams,TextEncoder,AbortController,Date,Promise,setTimeout,clearTimeout,setInterval:()=>0,clearInterval(){},WebSocket:Socket,importScripts(){},BRIDGE:{url:'ws://127.0.0.1:23456/browser',token:'a'.repeat(64)},chrome:{action:{setBadgeText:async()=>{}},alarms:{get:async()=>true,onAlarm:event},runtime:{onInstalled:event,onStartup:event,onMessage:event}}});
  const settle=async()=>{for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));};
  vm.runInContext(bundle.outputFiles[0]!.text,context);await settle();const socket=sockets[0]!;socket.onopen!();sent.shift();socket.onmessage!({data:JSON.stringify({type:'ready'})});
  const send=(id:string)=>socket.onmessage!({data:JSON.stringify({type:'hotel-command',id:id.repeat(32),request:row.request})});send('3');await settle();
  if(mode==='busy'){send('4');await settle();assert.equal(seen.length,1,row.name);}
  const response=sent.shift(),expected=mode==='busy'?row.busy:mode==='catch'?row.caught:row.invalid;
  assert.ok(response,`${row.name}/${mode} accepted`);assert.equal(response.type,'hotel-result');assert.equal(response.id,(mode==='busy'?'4':'3').repeat(32));
  assert.equal(response.result.status??response.result.outcome,expected,`${row.name}/${mode}`);assert.equal(response.cleanupComplete,mode==='invalid');
  if(row.name==='IHG prices')assert.equal(response.result.phase,mode==='busy'?'initialization':'cleanup');
  if(row.name==='Marriott proof')assert.equal(response.result.cleanupComplete,mode==='invalid');
  if(row.name!=='account'||mode!=='invalid')assert.doesNotMatch(JSON.stringify(response),/PRIVATE_INVALID|PRIVATE_EXCEPTION|synthetic-secret/);
  if('credential' in row.request)assert.deepEqual(JSON.parse(JSON.stringify(seen[0].credential)),{username:'',password:''});
  if(mode==='busy'){release();await settle();assert.equal(sent.shift().id,'3'.repeat(32));}
 }
});
