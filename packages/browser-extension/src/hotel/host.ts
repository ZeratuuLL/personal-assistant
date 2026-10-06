import {validInstallationId,installationAckMatches,installationReplyMatches} from './installation-protocol.js';
import {hyattRoomQuotesVersion,hyattRoomQuotesLimit,validHyattRoomQuotesRequest,hyattRoomQuotesMatch,type HyattRoomQuotesRequest,type HyattRoomQuotesResult} from './hyatt-room-quotes-protocol.js';
import {hyattPublicPriceVersion,hyattPublicPriceLimit,validHyattPublicPriceRequest,hyattPublicPricesMatch,type HyattPublicPriceRequest,type HyattPublicPriceResult} from './hyatt-public-price-protocol.js';
import {hyattNativeSearchVersion,hyattNativeSearchLimit,validHyattNativeSearchRequest,hyattNativeSearchMatches,type HyattNativeSearchRequest,type HyattNativeSearchResult} from './hyatt-native-search-protocol.js';
import {marriottPublicPriceVersion,marriottPublicPriceLimit,validMarriottPublicPriceRequest,marriottPublicPricesMatch,emptyMarriottPublicPrices,type MarriottPublicPriceRequest,type MarriottPublicPriceResult} from './marriott-public-price-protocol.js';
import {ihgPriceVersion,ihgPriceResponseLimit,validIhgPriceRequest,ihgPriceResultMatchesRequest,type IhgPriceRequest,type IhgPriceResult} from './ihg-price-protocol.js';
import {ihgPrepareVersion,validIhgPrepareRequest,validIhgPrepareResult,type IhgPrepareRequest,type IhgPrepareResult} from './ihg-prepare-protocol.js';
import {hiltonPrepareVersion,validHiltonPrepareRequest,validHiltonPrepareResult,type HiltonPrepareRequest,type HiltonPrepareResult} from './hilton-prepare-protocol.js';
import {ihgActivationVersion,validIhgActivationRequest,validIhgActivationResult,type IhgActivationRequest,type IhgActivationResult} from './ihg-activation-protocol.js';
import {marriottNativeSearchVersion,marriottNativeSearchLimit,validMarriottNativeSearchRequest,marriottNativeSearchMatchesRequest,type MarriottNativeSearchRequest,type MarriottNativeSearchResult} from './marriott-native-search-protocol.js';
import {marriottStaticCacheVersion,staticCacheLimit,validStaticCacheRequest,staticCacheMatchesRequest,type HotelStaticCacheRequest,type HotelStaticCacheResult} from './static-cache-protocol.js';
import {validIhgOwnershipRequest,validIhgOwnershipResult,type IhgOwnershipRequest,type IhgOwnershipResult} from './ihg-ownership-protocol.js';
import {validHotelRecoveryRequest,validMarriottRecoveryOperation,validMarriottFormProbeRequest,type MarriottFormProbeRequest,type MarriottFormProbeResult,recoveryResultMatchesRequest,clearRecoveryCredential,recoveryHumanTimeoutMs,hiltonRecoveryVersion,type HotelRecoveryRequest,type HiltonRecoveryRequest,type IhgRecoveryRequest,type MarriottRecoveryRequest,type MarriottRecoveryOperation,type HiltonRecoveryResult,type HotelRecoveryScope,type HiltonRecoveryProgress} from './recovery-protocol.js';
import {validHiltonPriceRequest,priceResultMatchesRequest,priceResponseLimit,type HiltonPriceRequest,type HiltonPriceResult} from './price-protocol.js';
import {discoveryRevision,validDiscoveryRequest,discoveryMatchesRequest,type HotelDiscoveryRequest,type HotelDiscoveryResult} from './discovery-protocol.js';
import {validObservationRequest,observationMatchesRequest,type HiltonObservationRequest,type HiltonObservationResult} from './observation-protocol.js';
import {marriottDestinationVersion,marriottDestinationLimit,validMarriottDestinationRequest,marriottDestinationMatchesRequest,type MarriottDestinationRequest,type MarriottDestinationResult} from './marriott-destination-protocol.js';
import {marriottAccountProofVersion,marriottAccountProofLimit,marriottAccountProofBudgetMs,marriottAccountProofMarginMs,validMarriottAccountProofRequest,validMarriottAccountProofCommand,validMarriottAccountProofResult,type MarriottAccountProofCommand,type MarriottAccountProofRequest,type MarriottAccountProofResult} from './marriott-account-protocol.js';
import {hyattAccountHumanTimeoutMs,manualHyattAccountRequest,type HyattAccountProgress,hyattAccountVersion,validHyattAccountRequest,hyattAccountCheckMatches,type HyattAccountRequest,type HyattAccountCheckResult} from './hyatt-account-protocol.js';
import {hyattRecoveryVersion,hyattRecoveryHumanTimeoutMs,validHyattRecoveryRequest,hyattRecoveryResultMatches,clearHyattRecoveryCredential,type HyattRecoveryRequest,type HyattRecoveryResult,type HyattRecoveryScope,type HyattRecoveryProgress} from './hyatt-recovery-protocol.js';
import {hyattBootstrapVersion,validHyattBootstrapRequest,hyattBootstrapResultMatches,validHyattFormProbeRequest,hyattFormProbeResultMatches,type HyattBootstrapRequest,type HyattBootstrapResult,type HyattBootstrapScope,type HyattFormProbeRequest,type HyattFormProbeResult,type HyattFormProbeTarget} from './hyatt-bootstrap-protocol.js';
import http from 'node:http';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {WebSocket,WebSocketServer} from 'ws';
import type {Connection} from '../install.js';
import {exactKeys} from '../protocol.js';
import {ihgAccountVersion,hotelProtocolVersion,hotelCapabilities,validHotelRequest,resultMatchesRequest,type HotelAccountRequest,type HotelAccountResult,type HotelProgress} from './protocol.js';

export class HotelHostError extends Error {
 constructor(readonly reason:'busy'|'connection-required'|'update-required'|'invalid-response'|'cancelled'|'timeout'|'cleanup-failed',readonly stage:'installation-probe'|'ihg-price-probe'|null=null){super(reason);}
}
export interface HotelHost {
 installation?(signal:AbortSignal,expectedId?:string):Promise<string>;
 hyattRoomQuotes?(request:HyattRoomQuotesRequest,signal:AbortSignal,timeout?:number):Promise<HyattRoomQuotesResult>;
 hyattPublicPrices?(request:HyattPublicPriceRequest,signal:AbortSignal,timeout?:number):Promise<HyattPublicPriceResult>;
 hyattNativeSearch?(request:HyattNativeSearchRequest,signal:AbortSignal,timeout?:number):Promise<HyattNativeSearchResult>;
 marriottPublicPrices(request:MarriottPublicPriceRequest,signal:AbortSignal,timeout?:number):Promise<MarriottPublicPriceResult>;
 ihgPrices?(request:IhgPriceRequest,signal:AbortSignal,timeout?:number):Promise<IhgPriceResult>;
 // Developer-only IHG recovery preparation, gated by its own version probe.
 prepareIhgRecovery?(request:IhgPrepareRequest,signal:AbortSignal):Promise<IhgPrepareResult>;
 // Developer-only Hilton recovery preparation, gated by its own version probe.
 prepareHiltonSignOut?(request:HiltonPrepareRequest,signal:AbortSignal):Promise<HiltonPrepareResult>;
 // Developer-only IHG site-session activation, gated by its own version probe.
 activateIhgSignIn?(request:IhgActivationRequest,signal:AbortSignal):Promise<IhgActivationResult>;
 marriottAccountProof?(request:MarriottAccountProofRequest,signal:AbortSignal,timeout?:number):Promise<MarriottAccountProofResult>;
 wait(signal:AbortSignal,timeout?:number):Promise<void>;
 run(request:HotelAccountRequest,signal:AbortSignal,timeout?:number,onProgress?:(event:HotelProgress)=>void):Promise<HotelAccountResult>;
 observe(request:HiltonObservationRequest,signal:AbortSignal,timeout?:number):Promise<HiltonObservationResult>;
 discover(request:HotelDiscoveryRequest,signal:AbortSignal,timeout?:number):Promise<HotelDiscoveryResult>;
 marriottNativeSearch(request:MarriottNativeSearchRequest,signal:AbortSignal,timeout?:number):Promise<MarriottNativeSearchResult>;
 marriottDestination(request:MarriottDestinationRequest,signal:AbortSignal,timeout?:number):Promise<MarriottDestinationResult>;
 cacheAssets(request:HotelStaticCacheRequest,signal:AbortSignal,timeout?:number):Promise<HotelStaticCacheResult>;
 search(request:HiltonPriceRequest,signal:AbortSignal,timeout?:number):Promise<HiltonPriceResult>;
 recover(request:HiltonRecoveryRequest,signal:AbortSignal,onVerification?:(event:HiltonRecoveryProgress)=>void):Promise<HiltonRecoveryResult>;
 recoverIhg?(request:IhgRecoveryRequest,signal:AbortSignal,onVerification?:(event:HiltonRecoveryProgress)=>void):Promise<HiltonRecoveryResult>;
 recoverMarriott?(request:MarriottRecoveryOperation,signal:AbortSignal,onVerification?:(event:HiltonRecoveryProgress)=>void):Promise<HiltonRecoveryResult>;
 probeMarriottForm?(request:MarriottFormProbeRequest,signal:AbortSignal):Promise<MarriottFormProbeResult>;
 inspectIhgOwnership?(request:IhgOwnershipRequest,signal:AbortSignal):Promise<IhgOwnershipResult>;
 checkHyatt?(request:HyattAccountRequest,signal:AbortSignal,timeout?:number,onProgress?:(event:HyattAccountProgress)=>void):Promise<HyattAccountCheckResult>;
 recoverHyatt?(request:HyattRecoveryRequest,signal:AbortSignal,onVerification?:(event:HyattRecoveryProgress)=>void):Promise<HyattRecoveryResult>;
 // Credential-free version probe; callers run it before arming suppression.
 prepareHyattBootstrap?(signal:AbortSignal):Promise<void>;
 // Credential-free Hilton recovery v12 probe; callers run it before dispatch.
 prepareHiltonRecovery?(signal:AbortSignal):Promise<void>;
 // Credential-free IHG account v12 probe; the credential worker runs it before
 // arming its single-attempt suppression, so a stale extension costs nothing.
 prepareIhgAccount?(signal:AbortSignal):Promise<void>;
 bootstrapHyatt?(request:HyattBootstrapRequest,signal:AbortSignal):Promise<HyattBootstrapResult>;
 // Credential-free, read-only login-form investigation (developer use).
 probeHyattForm?(request:HyattFormProbeRequest,signal:AbortSignal):Promise<HyattFormProbeResult>;
 close():Promise<void>;
}
export async function createHotelHost(connection:Pick<Connection,'port'|'token'|'extensionId'>,
 options:{cleanupTimeoutMs?:number;expectedInstallationId?:string;probeTimeoutMs?:number;probeLivenessTimeoutMs?:number}={}):Promise<HotelHost>{
 if(!Number.isInteger(connection.port)||connection.port<1024||connection.port>65535||
  !/^[a-f0-9]{64}$/.test(connection.token)||!/^[a-p]{32}$/.test(connection.extensionId))throw new HotelHostError('invalid-response');
 if(options.expectedInstallationId!==undefined&&!validInstallationId(options.expectedInstallationId))throw new HotelHostError('invalid-response');
 let browser:WebSocket|undefined,closed=false,closing:Promise<void>|undefined;
 let terminalReason:'busy'|undefined;
 let installationProbe:{id:string;socket:WebSocket;acknowledged:boolean;awaitingPong:boolean;pong:()=>void;finish:(reason?:HotelHostError['reason'],installationId?:string)=>void}|undefined;
 let ihgAccountProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let ihgPrepareProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let hiltonPrepareProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let ihgActivationProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let marriottAccountProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let hyattAccountProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let hyattRecoveryProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let hyattBootstrapProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let hiltonRecoveryProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 // The live socket that answered the Hilton v12 probe; cleared on disconnect.
 let hiltonRecoveryReadySocket:WebSocket|undefined;
 type BrowserResult=HyattAccountCheckResult|HyattRecoveryResult|HyattBootstrapResult|HyattFormProbeResult|MarriottAccountProofResult|HyattRoomQuotesResult|HyattPublicPriceResult|HyattNativeSearchResult|MarriottPublicPriceResult|IhgPriceResult|IhgPrepareResult|HiltonPrepareResult|IhgActivationResult|MarriottNativeSearchResult|HotelStaticCacheResult|HotelAccountResult|HiltonObservationResult|HotelDiscoveryResult|HiltonPriceResult|HiltonRecoveryResult|MarriottDestinationResult;
 type PendingBase={id:string;cancelReason?:'cancelled'|'timeout'|'busy';cancelTimer?:ReturnType<typeof setTimeout>;finish:(error?:HotelHostError,result?:BrowserResult)=>void;done:Promise<void>;renewDeadline:(ms:number)=>void};
 type Pending=PendingBase&({kind:'ihg-ownership';request:IhgOwnershipRequest}|{kind:'hyatt-account';request:HyattAccountRequest;progress?:(event:HyattAccountProgress)=>void;loginSeen:boolean}|{kind:'hyatt-recovery';request:HyattRecoveryScope;progress?:(event:HyattRecoveryProgress)=>void;verificationSeen:boolean}|{kind:'hyatt-bootstrap';request:HyattBootstrapScope}|{kind:'hyatt-form-probe';request:HyattBootstrapScope&{target?:HyattFormProbeTarget}}|{kind:'marriott-account-proof';request:MarriottAccountProofRequest}|{kind:'hyatt-room-quotes';request:HyattRoomQuotesRequest}|{kind:'hyatt-public-price';request:HyattPublicPriceRequest}|{kind:'hyatt-native-search';request:HyattNativeSearchRequest}|{kind:'marriott-public-prices';request:MarriottPublicPriceRequest}|{kind:'ihg-prices';request:IhgPriceRequest}|{kind:'ihg-prepare';request:IhgPrepareRequest}|{kind:'hilton-prepare';request:HiltonPrepareRequest}|{kind:'ihg-activation';request:IhgActivationRequest}|{kind:'marriott-native-search';request:MarriottNativeSearchRequest}|{kind:'marriott-destination';request:MarriottDestinationRequest}|{kind:'static-cache';request:HotelStaticCacheRequest}|{kind:'account';request:HotelAccountRequest;progress?:(event:HotelProgress)=>void}|{kind:'observation';request:HiltonObservationRequest}|{kind:'discovery';request:HotelDiscoveryRequest}|{kind:'prices';request:HiltonPriceRequest}|{kind:'recovery';request:HotelRecoveryScope;progress?:(event:HiltonRecoveryProgress)=>void;verificationSeen:boolean});
 let pending:Pending|undefined;
 let discoverySupported=false;
 let discoveryProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let publicPriceProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let ihgPriceProbe:{id:string;socket:WebSocket;awaitingPong:boolean;pong:()=>void;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let hyattRoomProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let hyattPublicProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let hyattProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let nativeSearchProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let marriottProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 let cacheProbe:{id:string;socket:WebSocket;finish:(reason?:HotelHostError['reason'])=>void}|undefined;
 const transportBusy=()=>!!(pending||installationProbe||ihgAccountProbe||ihgPrepareProbe||hiltonPrepareProbe||ihgActivationProbe||ihgPriceProbe||marriottAccountProbe||hyattAccountProbe||hyattRecoveryProbe||hyattBootstrapProbe||hiltonRecoveryProbe||hyattRoomProbe||hyattPublicProbe||hyattProbe||discoveryProbe||marriottProbe||cacheProbe||nativeSearchProbe||publicPriceProbe);
 const waiters=new Set<{resolve:()=>void;reject:(error:HotelHostError)=>void}>();
 const fail=(reason:HotelHostError['reason'],finishPending=true)=>{
  const error=new HotelHostError(reason);if(finishPending)pending?.finish(error);
  installationProbe?.finish(reason);ihgAccountProbe?.finish(reason);
  ihgPrepareProbe?.finish(reason==='cancelled'||reason==='busy'?reason:'update-required');
  hiltonPrepareProbe?.finish(reason==='cancelled'||reason==='busy'?reason:'update-required');
  ihgActivationProbe?.finish(reason==='cancelled'||reason==='busy'?reason:'update-required');
  ihgPriceProbe?.finish(reason);
  hyattAccountProbe?.finish(reason==='cancelled'||reason==='busy'?reason:'update-required');
  hyattRecoveryProbe?.finish(reason==='cancelled'||reason==='busy'?reason:'update-required');
  hyattBootstrapProbe?.finish(reason==='cancelled'||reason==='busy'?reason:'update-required');
  hiltonRecoveryProbe?.finish(reason==='cancelled'||reason==='busy'?reason:'update-required');
  marriottAccountProbe?.finish(reason==='cancelled'||reason==='busy'?reason:'update-required');
  publicPriceProbe?.finish(reason==='cancelled'||reason==='busy'?reason:'update-required');
  discoveryProbe?.finish(reason==='cancelled'||reason==='busy'?reason:'update-required');
  hyattRoomProbe?.finish(reason==='cancelled'||reason==='busy'?reason:'update-required');
  hyattPublicProbe?.finish(reason==='cancelled'||reason==='busy'?reason:'update-required');
  hyattProbe?.finish(reason==='cancelled'||reason==='busy'?reason:'update-required');
  nativeSearchProbe?.finish(reason==='cancelled'||reason==='busy'?reason:'update-required');
  marriottProbe?.finish(reason==='cancelled'||reason==='busy'?reason:'update-required');
  cacheProbe?.finish(reason==='cancelled'||reason==='busy'?reason:'update-required');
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
   if(hiltonRecoveryReadySocket===ws)hiltonRecoveryReadySocket=undefined;
   if(browser===ws){browser=undefined;discoverySupported=false;fail(pending?'cleanup-failed':terminalReason??'connection-required');}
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
    if(terminalReason){ws.terminate();return;}
    if(browser){
     // A second token-authenticated installation makes selection ambiguous. Never
     // adopt either peer again on this host; first await owned-operation cleanup.
     terminalReason='busy';fail('busy',false);cancel('busy');ws.terminate();return;
    }
    if(!exactKeys(hello,['type','token','version','capabilities'])||hello.version!==hotelProtocolVersion||
     JSON.stringify(hello.capabilities)!==JSON.stringify(hotelCapabilities)){fail('update-required');ws.terminate();return;}
    authenticated=true;clearTimeout(helloTimer);browser=ws;ws.send(JSON.stringify({type:'ready'}));
    for(const waiter of [...waiters])waiter.resolve();return;
   }
   if(browser!==ws)return;
   if(pending?.kind==='marriott-public-prices'&&frameBytes>marriottPublicPriceLimit){fail('invalid-response');ws.terminate();return;}
   if(pending?.kind==='ihg-prices'&&frameBytes>ihgPriceResponseLimit+4096){fail('invalid-response');ws.terminate();return;}
   if(pending?.kind==='hyatt-room-quotes'&&frameBytes>hyattRoomQuotesLimit+4096){fail('invalid-response');ws.terminate();return;}
   if(pending?.kind==='hyatt-public-price'&&frameBytes>hyattPublicPriceLimit){fail('invalid-response');ws.terminate();return;}
   if(pending?.kind==='hyatt-native-search'&&frameBytes>hyattNativeSearchLimit){fail('invalid-response');ws.terminate();return;}
   if(pending?.kind==='marriott-native-search'&&frameBytes>marriottNativeSearchLimit){fail('invalid-response');ws.terminate();return;}
   if(pending?.kind==='marriott-destination'&&frameBytes>marriottDestinationLimit){fail('invalid-response');ws.terminate();return;}
   if(pending?.kind==='marriott-account-proof'&&frameBytes>marriottAccountProofLimit+4096){fail('invalid-response');ws.terminate();return;}
   if(exactKeys(value,['type'])&&value.type==='ping'){ws.send(JSON.stringify({type:'pong'}));return;}
   if(exactKeys(value,['type'])&&value.type==='pong'){
    if(installationProbe?.socket===ws&&installationProbe.awaitingPong)installationProbe.pong();
    else if(ihgPriceProbe?.socket===ws&&ihgPriceProbe.awaitingPong)ihgPriceProbe.pong();
    return;
   }
   if(installationProbe?.socket===ws&&value&&typeof value==='object'&&
      ((value as {id?:unknown}).id===installationProbe.id||['hotel-installation','hotel-installation-ack'].includes(String((value as {type?:unknown}).type)))){
    const probe=installationProbe;
    if(installationAckMatches(value,probe.id)){probe.acknowledged=true;return;}
    if(installationReplyMatches(value,probe.id))probe.finish(undefined,value.installationId);else probe.finish('update-required');
    return;
   }
   if(ihgAccountProbe?.socket===ws&&value&&typeof value==='object'&&
      ((value as {id?:unknown}).id===ihgAccountProbe.id||(value as {type?:unknown}).type==='hotel-ihg-account-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-ihg-account-version'&&value.id===ihgAccountProbe.id&&value.version===ihgAccountVersion;
    ihgAccountProbe.finish(valid?undefined:'update-required');return;
   }
   if(ihgPrepareProbe?.socket===ws&&value&&typeof value==='object'&&
      ((value as {id?:unknown}).id===ihgPrepareProbe.id||(value as {type?:unknown}).type==='hotel-ihg-prepare-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-ihg-prepare-version'&&value.id===ihgPrepareProbe.id&&value.version===ihgPrepareVersion;
    ihgPrepareProbe.finish(valid?undefined:'update-required');return;
   }
   if(hiltonPrepareProbe?.socket===ws&&value&&typeof value==='object'&&
      ((value as {id?:unknown}).id===hiltonPrepareProbe.id||(value as {type?:unknown}).type==='hotel-hilton-prepare-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-hilton-prepare-version'&&value.id===hiltonPrepareProbe.id&&value.version===hiltonPrepareVersion;
    hiltonPrepareProbe.finish(valid?undefined:'update-required');return;
   }
   if(ihgActivationProbe?.socket===ws&&value&&typeof value==='object'&&
      ((value as {id?:unknown}).id===ihgActivationProbe.id||(value as {type?:unknown}).type==='hotel-ihg-activation-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-ihg-activation-version'&&value.id===ihgActivationProbe.id&&value.version===ihgActivationVersion;
    ihgActivationProbe.finish(valid?undefined:'update-required');return;
   }
   if(marriottAccountProbe?.socket===ws&&value&&typeof value==='object'&&
      ((value as {id?:unknown}).id===marriottAccountProbe.id||(value as {type?:unknown}).type==='hotel-marriott-account-proof-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-marriott-account-proof-version'&&value.id===marriottAccountProbe.id&&value.version===marriottAccountProofVersion;
    marriottAccountProbe.finish(valid?undefined:'update-required');return;
   }
   if(hyattAccountProbe?.socket===ws&&value&&typeof value==='object'&&
      ((value as {id?:unknown}).id===hyattAccountProbe.id||(value as {type?:unknown}).type==='hotel-hyatt-account-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-hyatt-account-version'&&value.id===hyattAccountProbe.id&&value.version===hyattAccountVersion;
    hyattAccountProbe.finish(valid?undefined:'update-required');return;
   }
   if(hyattRecoveryProbe?.socket===ws&&value&&typeof value==='object'&&
      ((value as {id?:unknown}).id===hyattRecoveryProbe.id||(value as {type?:unknown}).type==='hotel-hyatt-recovery-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-hyatt-recovery-version'&&value.id===hyattRecoveryProbe.id&&value.version===hyattRecoveryVersion;
    hyattRecoveryProbe.finish(valid?undefined:'update-required');return;
   }
   if(hyattBootstrapProbe?.socket===ws&&value&&typeof value==='object'&&
      ((value as {id?:unknown}).id===hyattBootstrapProbe.id||(value as {type?:unknown}).type==='hotel-hyatt-bootstrap-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-hyatt-bootstrap-version'&&value.id===hyattBootstrapProbe.id&&value.version===hyattBootstrapVersion;
    hyattBootstrapProbe.finish(valid?undefined:'update-required');return;
   }
   if(hiltonRecoveryProbe?.socket===ws&&value&&typeof value==='object'&&
      ((value as {id?:unknown}).id===hiltonRecoveryProbe.id||(value as {type?:unknown}).type==='hotel-hilton-recovery-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-hilton-recovery-version'&&value.id===hiltonRecoveryProbe.id&&value.version===hiltonRecoveryVersion;
    hiltonRecoveryProbe.finish(valid?undefined:'update-required');return;
   }
   if(discoveryProbe?.socket===ws&&value&&typeof value==='object'&&
      ((value as {id?:unknown}).id===discoveryProbe.id||(value as {type?:unknown}).type==='hotel-discovery-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-discovery-version'&&value.id===discoveryProbe.id&&value.version===discoveryRevision;
    discoveryProbe.finish(valid?undefined:'update-required');return;
   }
   if(publicPriceProbe?.socket===ws&&value&&typeof value==='object'&&((value as {id?:unknown}).id===publicPriceProbe.id||(value as {type?:unknown}).type==='hotel-marriott-public-price-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-marriott-public-price-version'&&value.id===publicPriceProbe.id&&value.version===marriottPublicPriceVersion;
    publicPriceProbe.finish(valid?undefined:'update-required');return;
   }
   if(ihgPriceProbe?.socket===ws&&value&&typeof value==='object'&&((value as {id?:unknown}).id===ihgPriceProbe.id||(value as {type?:unknown}).type==='hotel-ihg-price-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-ihg-price-version'&&value.id===ihgPriceProbe.id&&value.version===ihgPriceVersion;
    ihgPriceProbe.finish(valid?undefined:'update-required');return;
   }
   if(hyattRoomProbe?.socket===ws&&value&&typeof value==='object'&&((value as {id?:unknown}).id===hyattRoomProbe.id||(value as {type?:unknown}).type==='hotel-hyatt-room-quotes-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-hyatt-room-quotes-version'&&value.id===hyattRoomProbe.id&&value.version===hyattRoomQuotesVersion;
    hyattRoomProbe.finish(valid?undefined:'update-required');return;
   }
   if(hyattPublicProbe?.socket===ws&&value&&typeof value==='object'&&((value as {id?:unknown}).id===hyattPublicProbe.id||(value as {type?:unknown}).type==='hotel-hyatt-public-price-version')){
    const valid=exactKeys(value,['type','id','version'])&&value.type==='hotel-hyatt-public-price-version'&&value.id===hyattPublicProbe.id&&value.version===hyattPublicPriceVersion;
    hyattPublicProbe.finish(valid?undefined:'update-required');return;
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
   if(current.kind==='hyatt-account'&&manualHyattAccountRequest(current.request)&&message.type==='hotel-progress'&&exactKeys(message,['type','id','source','profile','event'])&&message.source==='hyatt'&&message.profile===current.request.profile&&message.event==='login-required'){
    if(!current.cancelReason&&!current.loginSeen){current.loginSeen=true;try{current.progress?.('login-required');}catch{cancel('cancelled');}}return;
   }
   if((current.kind==='recovery'||current.kind==='hyatt-recovery')&&message.type==='hotel-progress'&&exactKeys(message,['type','id','source','profile','event'])&&
     message.source===current.request.source&&message.profile===current.request.profile&&message.event==='verification-ready'){
    if(!current.cancelReason&&!current.verificationSeen){current.verificationSeen=true;current.renewDeadline((current.kind==='hyatt-recovery'?hyattRecoveryHumanTimeoutMs:recoveryHumanTimeoutMs)+10000);try{current.progress?.('verification-ready');}catch{cancel('cancelled');}}return;
   }
   if(message.type==='hotel-progress'&&exactKeys(message,['type','id','source','profile','event'])&&
      message.source===current.request.source&&message.profile===current.request.profile&&
      (message.event==='login-required'||message.event==='account-confirmation')&&current.kind==='account'&&current.request.action!=='check'){
    if(!current.cancelReason){try{current.progress?.(message.event);}catch{cancel('cancelled');}}return;
   }
   const retainedHumanTab=current.kind==='account'&&current.request.source==='ihg'&&message.humanTabRetained===true&&message.cleanupComplete===false&&
    message.result&&typeof message.result==='object'&&!['authenticated','cleanup-failed'].includes(String((message.result as HotelAccountResult).status));
   if(!exactKeys(message,['type','id','source','profile','result','cleanupComplete',...(retainedHumanTab?['humanTabRetained']:[])])||message.type!=='hotel-result'||
     message.source!==current.request.source||message.profile!==current.request.profile||
     !(current.kind==='ihg-ownership'?validIhgOwnershipResult(message.result,current.request):current.kind==='hyatt-account'?hyattAccountCheckMatches(message.result,current.request):current.kind==='hyatt-recovery'?hyattRecoveryResultMatches(message.result,current.request):current.kind==='hyatt-bootstrap'?hyattBootstrapResultMatches(message.result,current.request):current.kind==='hyatt-form-probe'?hyattFormProbeResultMatches(message.result,current.request):current.kind==='marriott-account-proof'?validMarriottAccountProofResult(message.result,current.request):current.kind==='hyatt-room-quotes'?hyattRoomQuotesMatch(message.result,current.request):current.kind==='hyatt-public-price'?hyattPublicPricesMatch(message.result,current.request):current.kind==='hyatt-native-search'?hyattNativeSearchMatches(message.result,current.request):current.kind==='marriott-public-prices'?marriottPublicPricesMatch(message.result,current.request):current.kind==='ihg-prices'?ihgPriceResultMatchesRequest(message.result,current.request):current.kind==='ihg-prepare'?validIhgPrepareResult(message.result,current.request):current.kind==='hilton-prepare'?validHiltonPrepareResult(message.result,current.request):current.kind==='ihg-activation'?validIhgActivationResult(message.result,current.request):current.kind==='marriott-native-search'?marriottNativeSearchMatchesRequest(message.result,current.request):current.kind==='marriott-destination'?marriottDestinationMatchesRequest(message.result,current.request):current.kind==='static-cache'?staticCacheMatchesRequest(message.result,current.request):current.kind==='recovery'?recoveryResultMatchesRequest(message.result,current.request):current.kind==='account'?resultMatchesRequest(message.result as HotelAccountResult,current.request):current.kind==='observation'?observationMatchesRequest(message.result,current.request):current.kind==='discovery'?discoveryMatchesRequest(message.result,current.request):priceResultMatchesRequest(message.result,current.request))||typeof message.cleanupComplete!=='boolean'||current.kind==='marriott-account-proof'&&(message.result as MarriottAccountProofResult).cleanupComplete!==message.cleanupComplete||current.kind==='hyatt-room-quotes'&&(message.result as HyattRoomQuotesResult).cleanupComplete!==message.cleanupComplete){
    current.finish(new HotelHostError('invalid-response'));ws.terminate();return;
   }
   if(!message.cleanupComplete&&!retainedHumanTab){current.finish(new HotelHostError('cleanup-failed'));ws.terminate();return;}
   current.finish(current.cancelReason?new HotelHostError(current.cancelReason):undefined,message.result as BrowserResult);
  });
 });
 const cancel=(reason:'cancelled'|'timeout'|'busy')=>{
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
 const dispatchCommand=(kind:'ihg-ownership'|'hyatt-account'|'hyatt-recovery'|'hyatt-bootstrap'|'hyatt-form-probe'|'marriott-account-proof'|'hyatt-room-quotes'|'hyatt-public-price'|'hyatt-native-search'|'marriott-public-prices'|'ihg-prices'|'ihg-prepare'|'hilton-prepare'|'ihg-activation'|'marriott-native-search'|'marriott-destination'|'static-cache'|'account'|'observation'|'discovery'|'prices'|'recovery',request:IhgOwnershipRequest|HyattAccountRequest|HyattRecoveryRequest|HyattBootstrapRequest|HyattFormProbeRequest|MarriottAccountProofRequest|HyattRoomQuotesRequest|HyattPublicPriceRequest|HyattNativeSearchRequest|MarriottPublicPriceRequest|IhgPriceRequest|IhgPrepareRequest|HiltonPrepareRequest|IhgActivationRequest|MarriottNativeSearchRequest|MarriottDestinationRequest|HotelStaticCacheRequest|HotelAccountRequest|HiltonObservationRequest|HotelDiscoveryRequest|HiltonPriceRequest|HotelRecoveryRequest|MarriottRecoveryOperation,signal:AbortSignal,timeout?:number,onProgress?:((event:HotelProgress)=>void)|((event:HiltonRecoveryProgress)=>void)|((event:HyattRecoveryProgress)=>void)|((event:HyattAccountProgress)=>void))=>new Promise<BrowserResult>((resolve,reject)=>{
   if(!validRequest(kind,request)){reject(new HotelHostError('invalid-response'));return;}
   if(terminalReason){reject(new HotelHostError(terminalReason));return;}
   if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
   if(transportBusy()){reject(new HotelHostError('busy'));return;}
   if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
   const id=randomBytes(16).toString('hex');let finishDone!:()=>void;
   const done=new Promise<void>(r=>{finishDone=r;});
   const abort=()=>cancel('cancelled');
   let timer=setTimeout(()=>cancel('timeout'),timeout??(kind==='ihg-ownership'?((request as IhgOwnershipRequest).target==='recovery-preflight'?70000:20000):kind==='hyatt-account'?(manualHyattAccountRequest(request as HyattAccountRequest)?hyattAccountHumanTimeoutMs+15000:70000):kind==='hyatt-recovery'?(request as HyattRecoveryRequest).automaticTimeoutMs:kind==='hyatt-bootstrap'?(request as HyattBootstrapRequest).automaticTimeoutMs:kind==='hyatt-form-probe'?(request as HyattFormProbeRequest).automaticTimeoutMs:kind==='marriott-account-proof'?70000:kind==='hyatt-room-quotes'?60000:kind==='hyatt-public-price'?75000:kind==='hyatt-native-search'?75000:kind==='ihg-prices'?165000:kind==='ihg-prepare'||kind==='ihg-activation'?95000:kind==='hilton-prepare'?105000:kind==='marriott-public-prices'?((request as MarriottPublicPriceRequest).roomPoints?130000:(request as MarriottPublicPriceRequest).points?105000:(request as MarriottPublicPriceRequest).rates?100000:75000):kind==='static-cache'?75000:kind==='recovery'?(request as HotelRecoveryRequest).automaticTimeoutMs:kind==='prices'?255000:kind==='marriott-native-search'?75000:kind==='discovery'||kind==='marriott-destination'?60000:kind==='observation'?135000:request.action==='check'?45000:15*60000+15000));
   const recoveryScope=kind==='recovery'&&(request as HotelRecoveryRequest|MarriottRecoveryOperation).source==='marriott'?{source:'marriott' as const,profile:request.profile,salt:(request as MarriottRecoveryOperation).salt,...((request as MarriottRecoveryOperation).action==='probe-form'?{probe:true as const}:{})}:kind==='recovery'?{source:(request as HiltonRecoveryRequest|IhgRecoveryRequest).source,profile:request.profile,expected:{...(request as HiltonRecoveryRequest|IhgRecoveryRequest).expected}}:undefined;
   const current:Pending={id,done,renewDeadline:ms=>{clearTimeout(timer);timer=setTimeout(()=>cancel('timeout'),ms);},...(kind==='ihg-ownership'?{kind,request:request as IhgOwnershipRequest}:kind==='hyatt-account'?{kind,request:request as HyattAccountRequest,progress:onProgress as ((event:HyattAccountProgress)=>void)|undefined,loginSeen:false}:kind==='hyatt-recovery'?{kind,request:{source:'hyatt' as const,profile:request.profile,expected:{...(request as HyattRecoveryRequest).expected}},progress:onProgress as ((event:HyattRecoveryProgress)=>void)|undefined,verificationSeen:false}:kind==='hyatt-bootstrap'?{kind,request:{source:'hyatt' as const,profile:request.profile}}:kind==='hyatt-form-probe'?{kind,request:{source:'hyatt' as const,profile:request.profile,...((request as HyattFormProbeRequest).target?{target:(request as HyattFormProbeRequest).target}:{})}}:kind==='marriott-account-proof'?{kind,request:request as MarriottAccountProofRequest}:kind==='hyatt-room-quotes'?{kind,request:request as HyattRoomQuotesRequest}:kind==='hyatt-public-price'?{kind,request:request as HyattPublicPriceRequest}:kind==='hyatt-native-search'?{kind,request:request as HyattNativeSearchRequest}:kind==='marriott-public-prices'?{kind,request:request as MarriottPublicPriceRequest}:kind==='ihg-prices'?{kind,request:request as IhgPriceRequest}:kind==='ihg-prepare'?{kind,request:request as IhgPrepareRequest}:kind==='hilton-prepare'?{kind,request:request as HiltonPrepareRequest}:kind==='ihg-activation'?{kind,request:request as IhgActivationRequest}:kind==='marriott-native-search'?{kind,request:request as MarriottNativeSearchRequest}:kind==='marriott-destination'?{kind,request:request as MarriottDestinationRequest}:kind==='static-cache'?{kind,request:request as HotelStaticCacheRequest}:kind==='recovery'?{kind,request:recoveryScope!,progress:onProgress as ((event:HiltonRecoveryProgress)=>void)|undefined,verificationSeen:false}:kind==='account'?{kind,request:request as HotelAccountRequest,progress:onProgress as ((event:HotelProgress)=>void)|undefined}:kind==='observation'?{kind,request:request as HiltonObservationRequest}:kind==='discovery'?{kind,request:request as HotelDiscoveryRequest}:{kind,request:request as HiltonPriceRequest}),finish:(error,result)=>{
    if(pending!==current)return;
    pending=undefined;clearTimeout(timer);clearTimeout(current.cancelTimer);signal.removeEventListener('abort',abort);
    finishDone();if(error)reject(error);else resolve(result!);
   }};
   pending=current;signal.addEventListener('abort',abort,{once:true});
   try{browser.send(JSON.stringify({type:'hotel-command',id,request}),error=>{if(error)current.finish(new HotelHostError('cleanup-failed'));});}
   catch{current.finish(new HotelHostError('cleanup-failed'));}
  });
 const validRequest=(kind:Parameters<typeof dispatchCommand>[0],request:Parameters<typeof dispatchCommand>[1]):boolean=>kind==='ihg-ownership'?validIhgOwnershipRequest(request):kind==='hyatt-account'?validHyattAccountRequest(request):kind==='hyatt-recovery'?validHyattRecoveryRequest(request):kind==='hyatt-bootstrap'?validHyattBootstrapRequest(request):kind==='hyatt-form-probe'?validHyattFormProbeRequest(request):kind==='marriott-account-proof'?validMarriottAccountProofRequest(request)||validMarriottAccountProofCommand(request):kind==='hyatt-room-quotes'?validHyattRoomQuotesRequest(request):kind==='hyatt-public-price'?validHyattPublicPriceRequest(request):kind==='hyatt-native-search'?validHyattNativeSearchRequest(request):kind==='marriott-public-prices'?validMarriottPublicPriceRequest(request):kind==='ihg-prices'?validIhgPriceRequest(request):kind==='ihg-prepare'?validIhgPrepareRequest(request):kind==='hilton-prepare'?validHiltonPrepareRequest(request):kind==='ihg-activation'?validIhgActivationRequest(request):kind==='marriott-native-search'?validMarriottNativeSearchRequest(request):kind==='marriott-destination'?validMarriottDestinationRequest(request):kind==='static-cache'?validStaticCacheRequest(request):kind==='recovery'?(request as {source?:unknown}).source==='marriott'?validMarriottRecoveryOperation(request):validHotelRecoveryRequest(request):kind==='account'?validHotelRequest(request):kind==='observation'?validObservationRequest(request):kind==='discovery'?validDiscoveryRequest(request):validHiltonPriceRequest(request);
 // Probes are transport-only, socket-bound and never infer a device-side pin.
 const installation=(signal:AbortSignal,expectedId?:string)=>new Promise<string>((resolve,reject)=>{
  if(expectedId!==undefined&&!validInstallationId(expectedId)){reject(new HotelHostError('invalid-response'));return;}
  if(terminalReason){reject(new HotelHostError(terminalReason));return;}
  if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(transportBusy()){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  const socket=browser,id=randomBytes(16).toString('hex');let livenessTimer:ReturnType<typeof setTimeout>|undefined;
  const abort=()=>probe.finish('cancelled');
  const timer=setTimeout(()=>{
   if(installationProbe!==probe)return;
   probe.awaitingPong=true;
   livenessTimer=setTimeout(()=>probe.finish('timeout'),options.probeLivenessTimeoutMs??1000);
   try{socket.send(JSON.stringify({type:'ping'}),error=>{if(error)probe.finish('connection-required');});}
   catch{probe.finish('connection-required');}
  },options.probeTimeoutMs??3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'],installationId?:string)=>{
   if(installationProbe!==probe)return;
   installationProbe=undefined;clearTimeout(timer);clearTimeout(livenessTimer);signal.removeEventListener('abort',abort);
   if(reason)reject(new HotelHostError(reason,'installation-probe'));
   else if(!validInstallationId(installationId))reject(new HotelHostError('invalid-response','installation-probe'));
   else if((expectedId!==undefined&&installationId!==expectedId)||(options.expectedInstallationId!==undefined&&installationId!==options.expectedInstallationId))reject(new HotelHostError('connection-required'));
   else resolve(installationId);
  },acknowledged:false,awaitingPong:false,pong:()=>{if(!probe.acknowledged)probe.finish('update-required');}};
  installationProbe=probe;signal.addEventListener('abort',abort,{once:true});
  try{socket.send(JSON.stringify({type:'hotel-installation',id}),error=>{if(error)probe.finish('connection-required');});}catch{probe.finish('connection-required');}
 });
 const ensureIhgAccount=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(terminalReason){reject(new HotelHostError(terminalReason));return;}
  if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(transportBusy()){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  const socket=browser,id=randomBytes(16).toString('hex');
  const abort=()=>probe.finish('cancelled'),timer=setTimeout(()=>probe.finish('update-required'),3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'])=>{
   if(ihgAccountProbe!==probe)return;
   ihgAccountProbe=undefined;clearTimeout(timer);signal.removeEventListener('abort',abort);
   if(reason)reject(new HotelHostError(reason));else resolve();
  }};
  ihgAccountProbe=probe;signal.addEventListener('abort',abort,{once:true});
  try{socket.send(JSON.stringify({type:'hotel-ihg-account-version',id}),error=>{if(error)probe.finish('update-required');});}catch{probe.finish('update-required');}
 });
 // Developer-only IHG recovery preparation negotiation (additive; hello unchanged).
 const ensureIhgPrepare=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(terminalReason){reject(new HotelHostError(terminalReason));return;}
  if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(transportBusy()){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  const socket=browser,id=randomBytes(16).toString('hex');
  const abort=()=>probe.finish('cancelled'),timer=setTimeout(()=>probe.finish('update-required'),3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'])=>{
   if(ihgPrepareProbe!==probe)return;
   ihgPrepareProbe=undefined;clearTimeout(timer);signal.removeEventListener('abort',abort);
   if(reason)reject(new HotelHostError(reason));else resolve();
  }};
  ihgPrepareProbe=probe;signal.addEventListener('abort',abort,{once:true});
  try{socket.send(JSON.stringify({type:'hotel-ihg-prepare-version',id}),error=>{if(error)probe.finish('update-required');});}catch{probe.finish('update-required');}
 });
 // Developer-only Hilton recovery preparation negotiation (additive; hello unchanged).
 const ensureHiltonPrepare=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(terminalReason){reject(new HotelHostError(terminalReason));return;}
  if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(transportBusy()){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  const socket=browser,id=randomBytes(16).toString('hex');
  const abort=()=>probe.finish('cancelled'),timer=setTimeout(()=>probe.finish('update-required'),3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'])=>{
   if(hiltonPrepareProbe!==probe)return;
   hiltonPrepareProbe=undefined;clearTimeout(timer);signal.removeEventListener('abort',abort);
   if(reason)reject(new HotelHostError(reason));else resolve();
  }};
  hiltonPrepareProbe=probe;signal.addEventListener('abort',abort,{once:true});
  try{socket.send(JSON.stringify({type:'hotel-hilton-prepare-version',id}),error=>{if(error)probe.finish('update-required');});}catch{probe.finish('update-required');}
 });
 // Developer-only IHG site-session activation negotiation (additive; hello unchanged).
 const ensureIhgActivation=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(terminalReason){reject(new HotelHostError(terminalReason));return;}
  if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(transportBusy()){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  const socket=browser,id=randomBytes(16).toString('hex');
  const abort=()=>probe.finish('cancelled'),timer=setTimeout(()=>probe.finish('update-required'),3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'])=>{
   if(ihgActivationProbe!==probe)return;
   ihgActivationProbe=undefined;clearTimeout(timer);signal.removeEventListener('abort',abort);
   if(reason)reject(new HotelHostError(reason));else resolve();
  }};
  ihgActivationProbe=probe;signal.addEventListener('abort',abort,{once:true});
  try{socket.send(JSON.stringify({type:'hotel-ihg-activation-version',id}),error=>{if(error)probe.finish('update-required');});}catch{probe.finish('update-required');}
 });
 const ensureMarriottAccountProof=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(terminalReason){reject(new HotelHostError(terminalReason));return;}
  if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(transportBusy()){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  const socket=browser,id=randomBytes(16).toString('hex');
  const abort=()=>probe.finish('cancelled'),timer=setTimeout(()=>probe.finish('update-required'),3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'])=>{
   if(marriottAccountProbe!==probe)return;
   marriottAccountProbe=undefined;clearTimeout(timer);signal.removeEventListener('abort',abort);
   if(reason)reject(new HotelHostError(reason));else resolve();
  }};
  marriottAccountProbe=probe;signal.addEventListener('abort',abort,{once:true});
  try{socket.send(JSON.stringify({type:'hotel-marriott-account-proof-version',id}),error=>{if(error)probe.finish('update-required');});}catch{probe.finish('update-required');}
 });
 const ensureHyattOperation=(kind:'account'|'recovery'|'bootstrap',signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(terminalReason){reject(new HotelHostError(terminalReason));return;}
  if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(transportBusy()){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  const socket=browser,id=randomBytes(16).toString('hex');
  const abort=()=>probe.finish('cancelled'),timer=setTimeout(()=>probe.finish('update-required'),3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'])=>{
   const selected=kind==='account'?hyattAccountProbe:kind==='recovery'?hyattRecoveryProbe:hyattBootstrapProbe;
   if(selected!==probe)return;
   if(kind==='account')hyattAccountProbe=undefined;else if(kind==='recovery')hyattRecoveryProbe=undefined;else hyattBootstrapProbe=undefined;
   clearTimeout(timer);signal.removeEventListener('abort',abort);
   if(reason)reject(new HotelHostError(reason));else resolve();
  }};
  if(kind==='account')hyattAccountProbe=probe;else if(kind==='recovery')hyattRecoveryProbe=probe;else hyattBootstrapProbe=probe;
  signal.addEventListener('abort',abort,{once:true});
  const type=kind==='account'?'hotel-hyatt-account-version':kind==='recovery'?'hotel-hyatt-recovery-version':'hotel-hyatt-bootstrap-version';
  try{socket.send(JSON.stringify({type,id}),error=>{if(error)probe.finish('update-required');});}catch{probe.finish('update-required');}
 });
 // Additive Hilton recovery negotiation; the global hello stays unchanged so
 // other sources keep working while an older extension awaits reload.
 const ensureHiltonRecovery=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(terminalReason){reject(new HotelHostError(terminalReason));return;}
  if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(transportBusy()){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  const socket=browser,id=randomBytes(16).toString('hex');
  const abort=()=>probe.finish('cancelled'),timer=setTimeout(()=>probe.finish('update-required'),3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'])=>{
   if(hiltonRecoveryProbe!==probe)return;
   hiltonRecoveryProbe=undefined;clearTimeout(timer);signal.removeEventListener('abort',abort);
   if(reason)reject(new HotelHostError(reason));else{if(browser===socket&&socket.readyState===WebSocket.OPEN)hiltonRecoveryReadySocket=socket;resolve();}
  }};
  hiltonRecoveryProbe=probe;signal.addEventListener('abort',abort,{once:true});
  try{socket.send(JSON.stringify({type:'hotel-hilton-recovery-version',id}),error=>{if(error)probe.finish('update-required');});}catch{probe.finish('update-required');}
 });
 const run=async(...args:Parameters<typeof dispatchCommand>):Promise<BrowserResult>=>{
  const [kind,request,signal]=args,runStarted=Date.now();
  try{
   // Validate input before either probe can produce transport activity.
   if(!validRequest(kind,request))throw new HotelHostError('invalid-response');
   const selected=browser;
   if(options.expectedInstallationId!==undefined)await installation(signal,options.expectedInstallationId);
   if((kind==='account'||kind==='recovery'||kind==='ihg-ownership')&&request.source==='ihg')await ensureIhgAccount(signal);
   if(kind==='hyatt-account')await ensureHyattOperation('account',signal);
   if(kind==='hyatt-recovery')await ensureHyattOperation('recovery',signal);
   if(kind==='hyatt-bootstrap'||kind==='hyatt-form-probe')await ensureHyattOperation('bootstrap',signal);
   // Probe at most once per live socket. A reconnect re-probes, and the probe's
   // elapsed time is subtracted so the extension is never promised stale time.
   if(kind==='recovery'&&(request as {source?:unknown}).source==='hilton'&&(hiltonRecoveryReadySocket!==browser||!browser)){
    const started=Date.now();await ensureHiltonRecovery(signal);
    const recovery=request as HiltonRecoveryRequest,left=Math.floor(recovery.automaticTimeoutMs-(Date.now()-started));
    if(left<1000)throw new HotelHostError('timeout');
    recovery.automaticTimeoutMs=left;
   }
   // Hilton account commands (check, manual, attach) share the same inspection,
   // so they need the same versioned handshake; an older extension is refused before
   // dispatch. Cached per live socket like recovery; the probe's time is taken
   // from the caller's command timeout.
   let accountTimeout=args[3];
   if(kind==='account'&&(request as {source?:unknown}).source==='hilton'&&(hiltonRecoveryReadySocket!==browser||!browser)){
    const started=Date.now();await ensureHiltonRecovery(signal);
    const total=accountTimeout??((request as HotelAccountRequest).action==='check'?45000:15*60000+15000),left=Math.floor(total-(Date.now()-started));
    if(left<1000)throw new HotelHostError('timeout');
    accountTimeout=left;
   }
   if(browser!==selected)throw new HotelHostError('connection-required');
   if(kind==='account'&&accountTimeout!==args[3])return dispatchCommand(kind,request,signal,accountTimeout,args[4]);
   // Marriott proof: the command budget comes from the caller's timeout still
   // left right before dispatch, minus a transport margin, clamped to the
   // protocol maximum. Too little time is refused without dispatching, and the
   // host timer is exactly that remaining time.
   if(kind==='marriott-account-proof'){
    const left=Math.floor((args[3]??70000)-(Date.now()-runStarted));
    if(left-marriottAccountProofMarginMs<marriottAccountProofBudgetMs.min)throw new HotelHostError('timeout');
    const command:MarriottAccountProofCommand={...(request as MarriottAccountProofRequest),budgetMs:Math.min(marriottAccountProofBudgetMs.max,left-marriottAccountProofMarginMs)};
    return dispatchCommand(kind,command,signal,left);
   }
   return dispatchCommand(...args);
  }finally{if(kind==='recovery')clearRecoveryCredential(request);if(kind==='hyatt-recovery'||kind==='hyatt-bootstrap')clearHyattRecoveryCredential(request);}
 };
 // Negotiate only this optional developer operation. Old extensions ignore
 // unknown messages, so failure returns an update instruction without a tab.
 const ensureDiscovery=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(terminalReason){reject(new HotelHostError(terminalReason));return;}
   if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(transportBusy()){reject(new HotelHostError('busy'));return;}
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
  if(terminalReason){reject(new HotelHostError(terminalReason));return;}
   if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(transportBusy()){reject(new HotelHostError('busy'));return;}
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
  if(terminalReason){reject(new HotelHostError(terminalReason));return;}
   if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(transportBusy()){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  const socket=browser,id=randomBytes(16).toString('hex'),abort=()=>probe.finish('cancelled'),timer=setTimeout(()=>probe.finish('update-required'),3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'])=>{if(publicPriceProbe!==probe)return;publicPriceProbe=undefined;clearTimeout(timer);signal.removeEventListener('abort',abort);if(reason)reject(new HotelHostError(reason));else resolve();}};
  publicPriceProbe=probe;signal.addEventListener('abort',abort,{once:true});
  try{socket.send(JSON.stringify({type:'hotel-marriott-public-price-version',id}),error=>{if(error)probe.finish('update-required');});}catch{probe.finish('update-required');}
 });
 const ensureIhgPrices=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(terminalReason){reject(new HotelHostError(terminalReason));return;}
  if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(transportBusy()){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  const socket=browser,id=randomBytes(16).toString('hex');let livenessTimer:ReturnType<typeof setTimeout>|undefined;
  const abort=()=>probe.finish('cancelled');
  const timer=setTimeout(()=>{
   if(ihgPriceProbe!==probe)return;
   probe.awaitingPong=true;
   livenessTimer=setTimeout(()=>probe.finish('timeout'),options.probeLivenessTimeoutMs??1000);
   try{socket.send(JSON.stringify({type:'ping'}),error=>{if(error)probe.finish('connection-required');});}
   catch{probe.finish('connection-required');}
  },options.probeTimeoutMs??3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'])=>{if(ihgPriceProbe!==probe)return;ihgPriceProbe=undefined;clearTimeout(timer);clearTimeout(livenessTimer);signal.removeEventListener('abort',abort);if(reason)reject(new HotelHostError(reason,'ihg-price-probe'));else resolve();},awaitingPong:false,pong:()=>probe.finish('update-required')};
  ihgPriceProbe=probe;signal.addEventListener('abort',abort,{once:true});
  try{socket.send(JSON.stringify({type:'hotel-ihg-price-version',id}),error=>{if(error)probe.finish('connection-required');});}catch{probe.finish('connection-required');}
 });
 const ensureMarriottNativeSearch=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(terminalReason){reject(new HotelHostError(terminalReason));return;}
   if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(transportBusy()){reject(new HotelHostError('busy'));return;}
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
 const ensureHyattRoomQuotes=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(terminalReason){reject(new HotelHostError(terminalReason));return;}
   if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(transportBusy()){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  const socket=browser,id=randomBytes(16).toString('hex');
  const abort=()=>probe.finish('cancelled'),timer=setTimeout(()=>probe.finish('update-required'),3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'])=>{
   if(hyattRoomProbe!==probe)return;
   hyattRoomProbe=undefined;clearTimeout(timer);signal.removeEventListener('abort',abort);
   if(reason)reject(new HotelHostError(reason));else resolve();
  }};
  hyattRoomProbe=probe;signal.addEventListener('abort',abort,{once:true});
  try{socket.send(JSON.stringify({type:'hotel-hyatt-room-quotes-version',id}),error=>{if(error)probe.finish('update-required');});}
  catch{probe.finish('update-required');}
 });
 const ensureHyattPublicPrice=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(terminalReason){reject(new HotelHostError(terminalReason));return;}
   if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(transportBusy()){reject(new HotelHostError('busy'));return;}
  if(browser?.readyState!==WebSocket.OPEN){reject(new HotelHostError('connection-required'));return;}
  const socket=browser,id=randomBytes(16).toString('hex');
  const abort=()=>probe.finish('cancelled'),timer=setTimeout(()=>probe.finish('update-required'),3000);
  const probe={id,socket,finish:(reason?:HotelHostError['reason'])=>{
   if(hyattPublicProbe!==probe)return;
   hyattPublicProbe=undefined;clearTimeout(timer);signal.removeEventListener('abort',abort);
   if(reason)reject(new HotelHostError(reason));else resolve();
  }};
  hyattPublicProbe=probe;signal.addEventListener('abort',abort,{once:true});
  try{socket.send(JSON.stringify({type:'hotel-hyatt-public-price-version',id}),error=>{if(error)probe.finish('update-required');});}
  catch{probe.finish('update-required');}
 });
 const ensureHyattNativeSearch=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(terminalReason){reject(new HotelHostError(terminalReason));return;}
   if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(transportBusy()){reject(new HotelHostError('busy'));return;}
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
  if(terminalReason){reject(new HotelHostError(terminalReason));return;}
   if(signal.aborted||closed||closing){reject(new HotelHostError('cancelled'));return;}
  if(transportBusy()){reject(new HotelHostError('busy'));return;}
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
 return {close,installation,
  checkHyatt:(request,signal,timeout,onProgress)=>run('hyatt-account',request,signal,timeout,onProgress) as Promise<HyattAccountCheckResult>,
  recoverHyatt:(request,signal,onVerification)=>run('hyatt-recovery',request,signal,undefined,onVerification) as Promise<HyattRecoveryResult>,
  prepareHyattBootstrap:signal=>ensureHyattOperation('bootstrap',signal),
  prepareHiltonRecovery:signal=>ensureHiltonRecovery(signal),
  prepareIhgAccount:signal=>ensureIhgAccount(signal),
  bootstrapHyatt:(request,signal)=>run('hyatt-bootstrap',request,signal) as Promise<HyattBootstrapResult>,
  probeHyattForm:(request,signal)=>run('hyatt-form-probe',request,signal) as Promise<HyattFormProbeResult>,
  marriottAccountProof:async(request,signal,timeout)=>{
   if(!validMarriottAccountProofRequest(request))throw new HotelHostError('invalid-response');
   // The caller's timeout covers negotiation too: only the time actually left
   // after the version probe is passed on (run() subtracts its own probes).
   const started=Date.now(),total=timeout??70000;
   const selected=browser;await ensureMarriottAccountProof(signal);if(browser!==selected)throw new HotelHostError('connection-required');
   return run('marriott-account-proof',request,signal,Math.floor(total-(Date.now()-started))) as Promise<MarriottAccountProofResult>;
  },
  hyattRoomQuotes:async(request,signal,timeout)=>{if(!validHyattRoomQuotesRequest(request))throw new HotelHostError('invalid-response');await ensureHyattRoomQuotes(signal);return run('hyatt-room-quotes',request,signal,timeout) as Promise<HyattRoomQuotesResult>;},
  hyattPublicPrices:async(request,signal,timeout)=>{if(!validHyattPublicPriceRequest(request))throw new HotelHostError('invalid-response');await ensureHyattPublicPrice(signal);return run('hyatt-public-price',request,signal,timeout) as Promise<HyattPublicPriceResult>;},
  hyattNativeSearch:async(request,signal,timeout)=>{if(!validHyattNativeSearchRequest(request))throw new HotelHostError('invalid-response');await ensureHyattNativeSearch(signal);return run('hyatt-native-search',request,signal,timeout) as Promise<HyattNativeSearchResult>;},
  wait:(signal,timeout=35000)=>new Promise<void>((resolve,reject)=>{
   if(terminalReason){reject(new HotelHostError(terminalReason));return;}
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
   return run('recovery',request,signal,undefined,onVerification) as Promise<HiltonRecoveryResult>;
  },
  // Credential-free, read-only IHG ownership inspection over the existing command
  // transport, gated by the IHG account version probe inside run().
  inspectIhgOwnership:async(request,signal)=>{
   if(!validIhgOwnershipRequest(request))throw new HotelHostError('invalid-response');
   return run('ihg-ownership',request,signal) as unknown as Promise<IhgOwnershipResult>;
  },
  recoverIhg:(request,signal,onVerification)=>{
   return run('recovery',request,signal,undefined,onVerification) as Promise<HiltonRecoveryResult>;
  },
  recoverMarriott:(request,signal,onVerification)=>{
   // A credential-free probe never travels through the credential method.
   if(validMarriottFormProbeRequest(request))return Promise.reject(new HotelHostError('invalid-response'));
   return run('recovery',request,signal,undefined,onVerification) as Promise<HiltonRecoveryResult>;
  },
  // Credential-free form investigation over the same recovery transport. The
  // Marriott account-proof version probe (v3, shared Marriott capability) must
  // succeed first, so an older extension or worker is refused before dispatch.
  probeMarriottForm:async(request,signal)=>{
   if(!validMarriottFormProbeRequest(request))throw new HotelHostError('invalid-response');
   const selected=browser;await ensureMarriottAccountProof(signal);if(browser!==selected)throw new HotelHostError('connection-required');
   return run('recovery',request,signal) as unknown as Promise<MarriottFormProbeResult>;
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
  ihgPrices:async(request,signal,timeout)=>{
   if(!validIhgPriceRequest(request))throw new HotelHostError('invalid-response');
   const selected=browser;await ensureIhgPrices(signal);if(browser!==selected)throw new HotelHostError('connection-required');return run('ihg-prices',request,signal,timeout) as Promise<IhgPriceResult>;
  },
  prepareIhgRecovery:async(request,signal)=>{
   if(!validIhgPrepareRequest(request))throw new HotelHostError('invalid-response');
   const selected=browser;await ensureIhgPrepare(signal);if(browser!==selected)throw new HotelHostError('connection-required');
   return run('ihg-prepare',request,signal) as Promise<IhgPrepareResult>;
  },
  prepareHiltonSignOut:async(request,signal)=>{
   if(!validHiltonPrepareRequest(request))throw new HotelHostError('invalid-response');
   const selected=browser;await ensureHiltonPrepare(signal);if(browser!==selected)throw new HotelHostError('connection-required');
   return run('hilton-prepare',request,signal) as Promise<HiltonPrepareResult>;
  },
  activateIhgSignIn:async(request,signal)=>{
   if(!validIhgActivationRequest(request))throw new HotelHostError('invalid-response');
   const selected=browser;await ensureIhgActivation(signal);if(browser!==selected)throw new HotelHostError('connection-required');
   return run('ihg-activation',request,signal) as Promise<IhgActivationResult>;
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
