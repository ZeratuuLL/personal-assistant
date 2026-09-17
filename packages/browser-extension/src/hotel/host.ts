import {hyattNativeSearchVersion,hyattNativeSearchLimit,validHyattNativeSearchRequest,hyattNativeSearchMatches,type HyattNativeSearchRequest,type HyattNativeSearchResult} from './hyatt-native-search-protocol.js';
import {marriottPublicPriceVersion,marriottPublicPriceLimit,validMarriottPublicPriceRequest,marriottPublicPricesMatch,emptyMarriottPublicPrices,type MarriottPublicPriceRequest,type MarriottPublicPriceResult} from './marriott-public-price-protocol.js';
import {marriottNativeSearchVersion,marriottNativeSearchLimit,validMarriottNativeSearchRequest,marriottNativeSearchMatchesRequest,type MarriottNativeSearchRequest,type MarriottNativeSearchResult} from './marriott-native-search-protocol.js';
import {marriottStaticCacheVersion,staticCacheLimit,validStaticCacheRequest,staticCacheMatchesRequest,type HotelStaticCacheRequest,type HotelStaticCacheResult} from './static-cache-protocol.js';
import {validHiltonRecoveryRequest,recoveryResultMatchesRequest,clearRecoveryCredential,recoveryHumanTimeoutMs,type HiltonRecoveryRequest,type HiltonRecoveryResult,type HiltonRecoveryScope,type HiltonRecoveryProgress} from './recovery-protocol.js';
import {validHiltonPriceRequest,priceResultMatchesRequest,priceResponseLimit,type HiltonPriceRequest,type HiltonPriceResult} from './price-protocol.js';
import {discoveryRevision,validDiscoveryRequest,discoveryMatchesRequest,type HotelDiscoveryRequest,type HotelDiscoveryResult} from './discovery-protocol.js';
import {validObservationRequest,observationMatchesRequest,type HiltonObservationRequest,type HiltonObservationResult} from './observation-protocol.js';
import {marriottDestinationVersion,marriottDestinationLimit,validMarriottDestinationRequest,marriottDestinationMatchesRequest,type MarriottDestinationRequest,type MarriottDestinationResult} from './marriott-destination-protocol.js';
import http from 'node:http';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {WebSocket,WebSocketServer} from 'ws';
import type {Connection} from '../install.js';
import {exactKeys} from '../protocol.js';
import {hotelProtocolVersion,hotelCapabilities,validHotelRequest,resultMatchesRequest,type HotelAccountRequest,type HotelAccountResult,type HotelProgress} from './protocol.js';

export class HotelHostError extends Error {
 constructor(readonly reason:'busy'|'connection-required'|'update-required'|'invalid-response'|'cancelled'|'timeout'|'cleanup-failed'){super(reason);}
}
export interface HotelHost {
 hyattNativeSearch?(request:HyattNativeSearchRequest,signal:AbortSignal,timeout?:number):Promise<HyattNativeSearchResult>;
 marriottPublicPrices(request:MarriottPublicPriceRequest,signal:AbortSignal,timeout?:number):Promise<MarriottPublicPriceResult>;
 wait(signal:AbortSignal,timeout?:number):Promise<void>;
 run(request:HotelAccountRequest,signal:AbortSignal,timeout?:number,onProgress?:(event:HotelProgress)=>void):Promise<HotelAccountResult>;
 observe(request:HiltonObservationRequest,signal:AbortSignal,timeout?:number):Promise<HiltonObservationResult>;
 discover(request:HotelDiscoveryRequest,signal:AbortSignal,timeout?:number):Promise<HotelDiscoveryResult>;
 marriottNativeSearch(request:MarriottNativeSearchRequest,signal:AbortSignal,timeout?:number):Promise<MarriottNativeSearchResult>;
 marriottDestination(request:MarriottDestinationRequest,signal:AbortSignal,timeout?:number):Promise<MarriottDestinationResult>;
 cacheAssets(request:HotelStaticCacheRequest,signal:AbortSignal,timeout?:number):Promise<HotelStaticCacheResult>;
 search(request:HiltonPriceRequest,signal:AbortSignal,timeout?:number):Promise<HiltonPriceResult>;
 recover(request:HiltonRecoveryRequest,signal:AbortSignal,onVerification?:(event:HiltonRecoveryProgress)=>void):Promise<HiltonRecoveryResult>;
 close():Promise<void>;
}
export async function createHotelHost(connection:Pick<Connection,'port'|'token'|'extensionId'>,
 options:{cleanupTimeoutMs?:number}={}):Promise<HotelHost>{
 if(!Number.isInteger(connection.port)||connection.port<1024||connection.port>65535||
  !/^[a-f0-9]{64}$/.test(connection.token)||!/^[a-p]{32}$/.test(connection.extensionId))throw new HotelHostError('invalid-response');
 let browser:WebSocket|undefined,closed=false,closing:Promise<void>|undefined;
 type BrowserResult=HyattNativeSearchResult|MarriottPublicPriceResult|MarriottNativeSearchResult|HotelStaticCacheResult|HotelAccountResult|HiltonObservationResult|HotelDiscoveryResult|HiltonPriceResult|HiltonRecoveryResult|MarriottDestinationResult;
 type PendingBase={id:string;cancelReason?:'cancelled'|'timeout';cancelTimer?:ReturnType<typeof setTimeout>;finish:(error?:HotelHostError,result?:BrowserResult)=>void;done:Promise<void>;renewDeadline:(ms:number)=>void};
 type Pending=PendingBase&({kind:'hyatt-native-search';request:HyattNativeSearchRequest}|{kind:'marriott-public-prices';request:MarriottPublicPriceRequest}|{kind:'marriott-native-search';request:MarriottNativeSearchRequest}|{kind:'marriott-destination';request:MarriottDestinationRequest}|{kind:'static-cache';request:HotelStaticCacheRequest}|{kind:'account';request:HotelAccountRequest;progress?:(event:HotelProgress)=>void}|{kind:'observation';request:HiltonObservationRequest}|{kind:'discovery';request:HotelDiscoveryRequest}|{kind:'prices';request:HiltonPriceRequest}|{kind:'recovery';request:HiltonRecoveryScope;progress?:(event:HiltonRecoveryProgress)=>void;verificationSeen:boolean});
 let pending:Pending|undefined;
 let discoverySupported=false;
 let discoveryProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let publicPriceProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let hyattProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let nativeSearchProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let marriottProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let cacheProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 const waiters=new Set<{resolve:()=>void;reject:(error:HotelHostError)=>void}>();
 const fail=(reason:HotelHostError['reason'])=>{
  const error=new HotelHostError(reason);pending?.finish(error);
  publicPriceProbe?.finish(reason==='cancelled'?'cancelled':'update-required');
  discoveryProbe?.finish(reason==='cancelled'?'cancelled':'update-required');
  hyattProbe?.finish(reason==='cancelled'?'cancelled':'update-required');
  nativeSearchProbe?.finish(reason==='cancelled'?'cancelled':'update-required');
  marriottProbe?.finish(reason==='cancelled'?'cancelled':'update-required');
  cacheProbe?.finish(reason==='cancelled'?'cancelled':'update-required');
  for(const waiter of [...waiters])waiter.reject(error);
 };
 const listener=http.createServer((request,response)=>{request.resume();response.writeHead(404,{'Cache-Control':'no-store'});response.end();});
 listener.requestTimeout=5000;listener.headersTimeout=5000;
 const peers=new WebSocketServer({noServer:true,maxPayload:staticCacheLimit});
 listener.on('upgrade',(request,socket,head)=>{
  if(closed||request.url!=='/browser'||request.headers.host!=='127.0.0.1:'+connection.port||
    request.headers.origin!=='chrome-extension://'+connection.extensionId){socket.destroy();return;}
  peers.handleUpgrade(request,socket,head,ws=>peers.emit('connection',ws));
 });
 peers.on('connection',(ws:WebSocket)=>{
  let authenticated=false;const helloTimer=setTimeout(()=>ws.terminate(),3000);helloTimer.unref();
  ws.on('error',()=>{});
  ws.on('close',()=>{
   clearTimeout(helloTimer);
   if(browser===ws){browser=undefined;discoverySupported=false;fail(pending?'cleanup-failed':'connection-required');}
  });
  ws.on('message',raw=>{
   let value:unknown;try{value=JSON.parse(raw.toString());}catch{ws.terminate();return;}
   // Preserve the old transport ceiling for every unrelated frame/kind.
   const frameBytes=Array.isArray(raw)?raw.reduce((n,b)=>n+b.length,0):raw.byteLength;
   if(frameBytes>priceResponseLimit+8192&&(!authenticated||browser!==ws||pending?.kind!=='static-cache'||!value||typeof value!=='object'||(value as {type?:unknown}).type!=='hotel-result'||(value as {id?:unknown}).id!==pending.id)){
    if(browser===ws)fail('invalid-response');ws.terminate();return;
   }
   if(!authenticated){
    if(!value||typeof value!=='object'||Array.isArray(value)){ws.terminate();return;}
    const hello=value as Record<string,unknown>;
    if(hello.type!=='hello'||typeof hello.token!=='string'||!/^[a-f0-9]{64}$/.test(hello.token)||
     !timingSafeEqual(Buffer.from(hello.token),Buffer.from(connection.token))){ws.terminate();return;}
    if(browser){ws.terminate();return;}
    if(!exactKeys(hello,['type','token','version','capabilities'])||hello.version!==hotelProtocolVersion||
     JSON.stringify(hello.capabilities)!==JSON.stringify(hotelCapabilities)){fail('update-required');ws.terminate();return;}
    authenticated=true;clearTimeout(helloTimer);browser=ws;ws.send(JSON.stringify({type:'ready'}));
    for(const waiter of [...waiters])waiter.resolve();return;
   }
   if(browser!==ws)return;
   if(pending?.kind==='marriott-public-prices'&&frameBytes>marriottPublicPriceLimit){fail('invalid-response');ws.terminate();return;}
   if(pending?.kind==='hyatt-native-search'&&frameBytes>hyattNativeSearchLimit){fail('invalid-response');ws.terminate();return;}
   if(pending?.kind==='marriott-native-search'&&frameBytes>marriottNativeSearchLimit){fail('invalid-response');ws.terminate();return;}
   if(pending?.kind==='marriott-destination'&&frameBytes>marriottDestinationLimit){fail('invalid-response');ws.terminate();return;}
   if(exactKeys(value,['type'])&&value.type==='ping'){ws.send(JSON.stringify({type:'pong'}));return;}
   if(discoveryProbe?.socket===ws&&value&&typeof value==='object'&&
      ((value as {id?:unknown}).id===discoveryProbe.id||(value as {type?:unknown}).type==='hotel-discovery-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-discovery-version'&&value.id===discoveryProbe.id&&value.version===discoveryRevision;
    discoveryProbe.finish(valid?undefined:'update-required');return;
   }
   if(publicPriceProbe?.socket===ws&&value&&typeof value==='object'&&((value as {id?:unknown}).id===publicPriceProbe.id||(value as {type?:unknown}).type==='hotel-marriott-public-price-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-marriott-public-price-version'&&value.id===publicPriceProbe.id&&value.version===marriottPublicPriceVersion;
    publicPriceProbe.finish(valid?undefined:'update-required');return;
   }
   if(hyattProbe?.socket===ws&&value&&typeof value==='object'&&((value as {id?:unknown}).id===hyattProbe.id||(value as {type?:unknown}).type==='hotel-hyatt-native-search-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-hyatt-native-search-version'&&value.id===hyattProbe.id&&value.version===hyattNativeSearchVersion;
    hyattProbe.finish(valid?undefined:'update-required');return;
   }
   if(nativeSearchProbe?.socket===ws&&value&&typeof value==='object'&&
      ((value as {id?:unknown}).id===nativeSearchProbe.id||(value as {type?:unknown}).type==='hotel-marriott-native-search-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-marriott-native-search-version'&&value.id===nativeSearchProbe.id&&value.version===marriottNativeSearchVersion;
    nativeSearchProbe.finish(valid?undefined:'update-required');return;
   }
   if(marriottProbe?.socket===ws&&value&&typeof value==='object'&&
      ((value as {id?:unknown}).id===marriottProbe.id||(value as {type?:unknown}).type==='hotel-marriott-destination-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-marriott-destination-version'&&value.id===marriottProbe.id&&value.version===marriottDestinationVersion;
    marriottProbe.finish(valid?undefined:'update-required');return;
   }
   if(cacheProbe?.socket===ws&&value&&typeof value==='object'&&
      ((value as {id?:unknown}).id===cacheProbe.id||(value as {type?:unknown}).type==='hotel-marriott-static-cache-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-marriott-static-cache-version'&&value.id===cacheProbe.id&&value.version===marriottStaticCacheVersion;
    cacheProbe.finish(valid?undefined:'update-required');return;
   }
   const current=pending;if(!current)return;
   if(!value||typeof value!=='object'||(value as {id?:unknown}).id!==current.id)return;
   const message=value as Record<string,unknown>;
   if(current.kind==='recovery'&&message.type==='hotel-progress'&&exactKeys(message,['type','id','source','profile','event'])&&
     message.source===current.request.source&&message.profile===current.request.profile&&message.event==='verification-ready'){
    if(!current.cancelReason&&!current.verificationSeen){current.verificationSeen=true;current.renewDeadline(recoveryHumanTimeoutMs+10000);try{current.progress?.('verification-ready');}catch{cancel('cancelled');}}return;
   }
   if(message.type==='hotel-progress'&&exactKeys(message,['type','id','source','profile','event'])&&
      message.source===current.request.source&&message.profile===current.request.profile&&
      (message.event==='login-required'||message.event==='account-confirmation')&&current.kind==='account'&&current.request.action!=='check'){
    if(!current.cancelReason){try{current.progress?.(message.event);}catch{cancel('cancelled');}}return;
   }
   if(!exactKeys(message,['type','id','source','profile','result','cleanupComplete'])||message.type!=='hotel-result'||
     message.source!==current.request.source||message.profile!==current.request.profile||
     !(current.kind==='hyatt-native-search'?hyattNativeSearchMatches(message.result,current.request):current.kind==='marriott-public-prices'?marriottPublicPricesMatch(message.result,current.request):current.kind==='marriott-native-search'?marriottNativeSearchMatchesRequest(message.result,current.request):current.kind==='marriott-destination'?marriottDestinationMatchesRequest(message.result,current.request):current.kind==='static-cache'?staticCacheMatchesRequest(message.result,current.request):current.kind==='recovery'?recoveryResultMatchesRequest(message.result,current.request):current.kind==='account'?resultMatchesRequest(message.result as HotelAccountResult,current.request):current.kind==='observation'?observationMatchesRequest(message.result,current.request):current.kind==='discovery'?discoveryMatchesRequest(message.result,current.request):priceResultMatchesRequest(message.result,current.request))||typeof message.cleanupComplete!=='boolean'){
    current.finish(new HotelHostError('invalid-response'));ws.terminate();return;
   }
   if(!message.cleanupComplete){current.finish(new HotelHostError('cleanup-failed'));ws.terminate();return;}
   current.finish(current.cancelReason?new HotelHostError(current.cancelReason):undefined,message.result as BrowserResult);
  });
 });
 const cancel=(reason:'cancelled'|'timeout')=>{
  const current=pending;if(!current||current.cancelReason)return;
  current.cancelReason=reason;
  if(browser?.readyState!==WebSocket.OPEN){current.finish(new HotelHostError('cleanup-failed'));return;}
  browser.send(JSON.stringify({type:'hotel-cancel',id:current.id}));
  current.cancelTimer=setTimeout(()=>{current.finish(new HotelHostError('cleanup-failed'));browser?.terminate();},options.cleanupTimeoutMs??15000);
 };
 const close=()=>closing??=(async()=>{
  if(closed)return;
  if(pending){const done=pending.done;cancel('cancelled');await done;}
  closed=true;fail('cancelled');
  for(const peer of peers.clients)peer.terminate();
  await new Promise<void>(resolve=>peers.close(()=>resolve()));
  listener.closeAllConnections();await new Promise<void>(resolve=>listener.close(()=>resolve()));
 })();
 try{await new Promise<void>((resolve,reject)=>{listener.once('error',reject);listener.listen(connection.port,'127.0.0.1',()=>{listener.off('error',reject);resolve();});});}
 catch{await close();throw new HotelHostError('busy');}
 const run=(kind:'hyatt-native-search'|'marriott-public-prices'|'marriott-native-search'|'marriott-destination'|'static-cache'|'account'|'observation'|'discovery'|'prices'|'recovery',request:HyattNativeSearchRequest|MarriottPublicPriceRequest|MarriottNativeSearchRequest|MarriottDestinationRequest|HotelStaticCacheRequest|HotelAccountRequest|HiltonObservationRequest|HotelDiscoveryRequest|HiltonPriceRequest|HiltonRecoveryRequest,signal:AbortSignal,timeout?:number,onProgress?:((event:HotelProgress)=>void)|((event:HiltonRecoveryProgress)=>void))=>new Promise<BrowserResult>((resolve,reject)=>{
   if(!(kind==='hyatt-native-search'?validHyattNativeSearchRequest(request):kind==='marriott-public-prices'?validMarriottPublicPriceRequest(request):kind==='marriott-native-search'?validMarriottNativeSearchRequest(request):kind==='marriott-destination'?validMarriottDestinationRequest(request):kind==='static-cache'?validStaticCacheRequest(request):kind==='recovery'?validHiltonRecoveryRequest(request):kind==='account'?validHotelRequest(request):kind==='observation'?validObservationRequest(request):kind==='discovery'?validDiscoveryRequest(request):validHiltonPriceRequest(request))){reject(new HotelHostError('invalid-response'));return;}
   if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
   if(pending||hyattProbe||discoveryProbe||marriottProbe||cacheProbe||nativeSearchProbe||publicPriceProbe){reject(new HotelHostError('busy'));return;}
   if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
   const id=randomBytes(16).toString('hex');let finishDone!:()=>void;
   const done=new Promise<void>(r=>{finishDone=r;});
   const abort=()=>cancel('cancelled');
   let timer=setTimeout(()=>cancel('timeout'),timeout??(kind==='hyatt-native-search'?75000:kind==='marriott-public-prices'?75000:kind==='static-cache'?75000:kind==='recovery'?(request as HiltonRecoveryRequest).automaticTimeoutMs:kind==='prices'?255000:kind==='marriott-native-search'?75000:kind==='discovery'||kind==='marriott-destination'?60000:kind==='observation'?135000:request.action==='check'?45000:15*60000+15000));
   const current:Pending={id,done,renewDeadline:ms=>{clearTimeout(timer);timer=setTimeout(()=>cancel('timeout'),ms);},...(kind==='hyatt-native-search'?{kind,request:request as HyattNativeSearchRequest}:kind==='marriott-public-prices'?{kind,request:request as MarriottPublicPriceRequest}:kind==='marriott-native-search'?{kind,request:request as MarriottNativeSearchRequest}:kind==='marriott-destination'?{kind,request:request as MarriottDestinationRequest}:kind==='static-cache'?{kind,request:request as HotelStaticCacheRequest}:kind==='recovery'?{kind,request:{source:'hilton' as const,profile:request.profile,expected:{...(request as HiltonRecoveryRequest).expected}},progress:onProgress as ((event:HiltonRecoveryProgress)=>void)|undefined,verificationSeen:false}:kind==='account'?{kind,request:request as HotelAccountRequest,progress:onProgress as ((event:HotelProgress)=>void)|undefined}:kind==='observation'?{kind,request:request as HiltonObservationRequest}:kind==='discovery'?{kind,request:request as HotelDiscoveryRequest}:{kind,request:request as HiltonPriceRequest}),finish:(error,result)=>{
    if(pending!==current)return;
    pending=undefined;clearTimeout(timer);clearTimeout(current.cancelTimer);signal.removeEventListener('abort',abort);
    finishDone();if(error)reject(error);else resolve(result!);
   }};
   pending=current;signal.addEventListener('abort',abort,{once:true});
   try{browser.send(JSON.stringify({type:'hotel-command',id,request}),error=>{if(error)current.finish(new HotelHostError('cleanup-failed'));});}
   catch{current.finish(new HotelHostError('cleanup-failed'));}
  });
 // Negotiate only this optional developer operation. Old extensions ignore
 // unknown messages, so failure returns an update instruction without a tab.
 const ensureDiscovery=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(pending||hyattProbe||discoveryProbe||marriottProbe||cacheProbe||nativeSearchProbe||publicPriceProbe){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  if(discoverySupported){resolve();return;}
  const socket=browser,id=randomBytes(16).toString('hex');
  const abort=()=>probe.finish('cancelled');
  const timer=setTimeout(()=>probe.finish('update-required'),3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'])=>{
   if(discoveryProbe!==probe)return;
   discoveryProbe=undefined;clearTimeout(timer);signal.removeEventListener('abort',abort);
   if(reason)reject(new HotelHostError(reason));else{discoverySupported=true;resolve();}
  }};
  discoveryProbe=probe;signal.addEventListener('abort',abort,{once:true});
  try{socket.send(JSON.stringify({type:'hotel-discovery-version',id}),error=>{if(error)probe.finish('update-required');});}
  catch{probe.finish('update-required');}
 });
 // A fresh socket-bound challenge is required for every destination operation;
 // earlier discovery or destination answers cannot authorize this action.
 const ensureMarriottDestination=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(pending||hyattProbe||discoveryProbe||marriottProbe||cacheProbe||nativeSearchProbe||publicPriceProbe){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  const socket=browser,id=randomBytes(16).toString('hex');
  const abort=()=>probe.finish('cancelled'),timer=setTimeout(()=>probe.finish('update-required'),3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'])=>{
   if(marriottProbe!==probe)return;
   marriottProbe=undefined;clearTimeout(timer);signal.removeEventListener('abort',abort);
   if(reason)reject(new HotelHostError(reason));else resolve();
  }};
  marriottProbe=probe;signal.addEventListener('abort',abort,{once:true});
  try{socket.send(JSON.stringify({type:'hotel-marriott-destination-version',id}),error=>{if(error)probe.finish('update-required');});}
  catch{probe.finish('update-required');}
 });
 const ensureMarriottPublicPrices=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(pending||hyattProbe||discoveryProbe||marriottProbe||cacheProbe||nativeSearchProbe||publicPriceProbe){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  const socket=browser,id=randomBytes(16).toString('hex'),abort=()=>probe.finish('cancelled'),timer=setTimeout(()=>probe.finish('update-required'),3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'])=>{if(publicPriceProbe!==probe)return;publicPriceProbe=undefined;clearTimeout(timer);signal.removeEventListener('abort',abort);if(reason)reject(new HotelHostError(reason));else resolve();}};
  publicPriceProbe=probe;signal.addEventListener('abort',abort,{once:true});
  try{socket.send(JSON.stringify({type:'hotel-marriott-public-price-version',id}),error=>{if(error)probe.finish('update-required');});}catch{probe.finish('update-required');}
 });
 const ensureMarriottNativeSearch=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(pending||hyattProbe||discoveryProbe||marriottProbe||cacheProbe||nativeSearchProbe||publicPriceProbe){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  const socket=browser,id=randomBytes(16).toString('hex');
  const abort=()=>probe.finish('cancelled'),timer=setTimeout(()=>probe.finish('update-required'),3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'])=>{
   if(nativeSearchProbe!==probe)return;
   nativeSearchProbe=undefined;clearTimeout(timer);signal.removeEventListener('abort',abort);
   if(reason)reject(new HotelHostError(reason));else resolve();
  }};
  nativeSearchProbe=probe;signal.addEventListener('abort',abort,{once:true});
  try{socket.send(JSON.stringify({type:'hotel-marriott-native-search-version',id}),error=>{if(error)probe.finish('update-required');});}
  catch{probe.finish('update-required');}
 });
 const ensureHyattNativeSearch=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(pending||hyattProbe||discoveryProbe||marriottProbe||cacheProbe||nativeSearchProbe||publicPriceProbe){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  const socket=browser,id=randomBytes(16).toString('hex');
  const abort=()=>probe.finish('cancelled'),timer=setTimeout(()=>probe.finish('update-required'),3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'])=>{
   if(hyattProbe!==probe)return;
   hyattProbe=undefined;clearTimeout(timer);signal.removeEventListener('abort',abort);
   if(reason)reject(new HotelHostError(reason));else resolve();
  }};
  hyattProbe=probe;signal.addEventListener('abort',abort,{once:true});
  try{socket.send(JSON.stringify({type:'hotel-hyatt-native-search-version',id}),error=>{if(error)probe.finish('update-required');});}
  catch{probe.finish('update-required');}
 });
 // A distinct per-operation probe rejects pre-0.1.31 bundles before tab creation.
 const ensureMarriottStaticCache=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(pending||hyattProbe||discoveryProbe||marriottProbe||cacheProbe||nativeSearchProbe||publicPriceProbe){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  const socket=browser,id=randomBytes(16).toString('hex');
  const abort=()=>probe.finish('cancelled'),timer=setTimeout(()=>probe.finish('update-required'),3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'])=>{
   if(cacheProbe!==probe)return;
   cacheProbe=undefined;clearTimeout(timer);signal.removeEventListener('abort',abort);
   if(reason)reject(new HotelHostError(reason));else resolve();
  }};
  cacheProbe=probe;signal.addEventListener('abort',abort,{once:true});
  try{socket.send(JSON.stringify({type:'hotel-marriott-static-cache-version',id}),error=>{if(error)probe.finish('update-required');});}
  catch{probe.finish('update-required');}
 });
 return {close,
  hyattNativeSearch:async(request,signal,timeout)=>{if(!validHyattNativeSearchRequest(request))throw new HotelHostError('invalid-response');await ensureHyattNativeSearch(signal);return run('hyatt-native-search',request,signal,timeout) as Promise<HyattNativeSearchResult>;},
  wait:(signal,timeout=35000)=>new Promise<void>((resolve,reject)=>{
   if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
   if(browser?.readyState===WebSocket.OPEN){resolve();return;}
   const cleanup=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);waiters.delete(waiter);};
   const waiter={resolve:()=>{cleanup();resolve();},reject:(error:HotelHostError)=>{cleanup();reject(error);}};
   const abort=()=>waiter.reject(new HotelHostError('cancelled'));
   const timer=setTimeout(()=>waiter.reject(new HotelHostError('connection-required')),timeout);
   waiters.add(waiter);signal.addEventListener('abort',abort,{once:true});
  }),
  run:(request,signal,timeout,onProgress)=>run('account',request,signal,timeout,onProgress) as Promise<HotelAccountResult>,
  observe:(request,signal,timeout)=>run('observation',request,signal,timeout) as Promise<HiltonObservationResult>,
  recover:(request,signal,onVerification)=>{
   // The synchronous dispatcher serializes once; pending state contains scope only.
   // Scrub even validation/connection failures and never include requests in errors.
   try{return run('recovery',request,signal,undefined,onVerification) as Promise<HiltonRecoveryResult>;}
   finally{clearRecoveryCredential(request);}
  },
  cacheAssets:async(request,signal,timeout)=>{
   if(!validStaticCacheRequest(request))throw new HotelHostError('invalid-response');
   if(request.source==='marriott')await ensureMarriottStaticCache(signal);else await ensureDiscovery(signal);
   return run('static-cache',request,signal,timeout) as Promise<HotelStaticCacheResult>;
  },
  search:(request,signal,timeout)=>run('prices',request,signal,timeout) as Promise<HiltonPriceResult>,
  discover:async(request,signal,timeout)=>{
   if(!validDiscoveryRequest(request))throw new HotelHostError('invalid-response');
   await ensureDiscovery(signal);
   return run('discovery',request,signal,timeout) as Promise<HotelDiscoveryResult>;
  },
  marriottPublicPrices:async(request,signal,timeout)=>{
   if(!validMarriottPublicPriceRequest(request))throw new HotelHostError('invalid-response');
   await ensureMarriottPublicPrices(signal);return run('marriott-public-prices',request,signal,timeout) as Promise<MarriottPublicPriceResult>;
  },
  marriottNativeSearch:async(request,signal,timeout)=>{
   if(!validMarriottNativeSearchRequest(request))throw new HotelHostError('invalid-response');
   await ensureMarriottNativeSearch(signal);
   return run('marriott-native-search',request,signal,timeout) as Promise<MarriottNativeSearchResult>;
  },
  marriottDestination:async(request,signal,timeout)=>{
   if(!validMarriottDestinationRequest(request))throw new HotelHostError('invalid-response');
   await ensureMarriottDestination(signal);
   return run('marriott-destination',request,signal,timeout) as Promise<MarriottDestinationResult>;
  },
 };
}
