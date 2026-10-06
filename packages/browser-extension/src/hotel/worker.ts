import {trackIhgHumanTabCreated,inspectIhgOwnership} from './ihg-human-ownership.js';
import {validIhgOwnershipRequest,validIhgOwnershipResult,type IhgOwnershipRequest} from './ihg-ownership-protocol.js';
import {createInstallationReader,type InstallationStorage} from './installation.js';
import {validInstallationProbe,installationProtocolVersion} from './installation-protocol.js';
import {hyattRoomQuotesVersion,validHyattRoomQuotesRequest,hyattRoomQuotesMatch,emptyHyattRoomQuotes,type HyattRoomQuotesRequest} from './hyatt-room-quotes-protocol.js';
import {performHyattRoomQuotes} from './hyatt-room-quotes-flow.js';
import {hyattPublicPriceVersion,validHyattPublicPriceRequest,hyattPublicPricesMatch,emptyHyattPublicPrices,type HyattPublicPriceRequest} from './hyatt-public-price-protocol.js';
import {performHyattPublicPriceSearch} from './hyatt-public-price-flow.js';
import {hyattNativeSearchVersion,validHyattNativeSearchRequest,hyattNativeSearchMatches,emptyHyattNativeSearch,type HyattNativeSearchRequest} from './hyatt-native-search-protocol.js';
import {performHyattNativeSearch} from './hyatt-native-search-flow.js';
import {marriottPublicPriceVersion,marriottPublicPriceLimit,validMarriottPublicPriceRequest,marriottPublicPricesMatch,emptyMarriottPublicPrices,type MarriottPublicPriceRequest,type MarriottPublicPriceResult} from './marriott-public-price-protocol.js';
import {performMarriottPublicPriceSearch} from './marriott-public-price-flow.js';
import {marriottNativeSearchVersion,validMarriottNativeSearchRequest,marriottNativeSearchMatchesRequest,emptyMarriottNativeSearch,type MarriottNativeSearchRequest} from './marriott-native-search-protocol.js';
import {performMarriottNativeSearch} from './marriott-native-search-flow.js';
import {marriottStaticCacheVersion,validStaticCacheRequest,staticCacheMatchesRequest,emptyStaticCache,type HotelStaticCacheRequest} from './static-cache-protocol.js';
import {performHotelStaticCache} from './static-cache-flow.js';
import {hiltonRecoveryVersion,validHotelRecoveryRequest,validHiltonRecoveryRequest,validIhgRecoveryRequest,validMarriottRecoveryOperation,recoveryResultMatchesRequest,clearRecoveryCredential,type HotelRecoveryRequest,type MarriottRecoveryOperation} from './recovery-protocol.js';
import {performHiltonRecovery} from './recovery-flow.js';
import {performIhgRecovery,performIhgRecoveryPreflight} from './ihg-recovery-flow.js';
import {performMarriottRecovery} from './marriott-recovery-flow.js';
import {validHiltonPriceRequest,priceResultMatchesRequest,type HiltonPriceRequest} from './price-protocol.js';
import {performHiltonPriceSearch,emptyPriceResult} from './price-flow.js';
import {ihgPriceVersion,validIhgPriceRequest,ihgPriceResultMatchesRequest,emptyIhgPriceResult,type IhgPriceRequest} from './ihg-price-protocol.js';
import {performIhgPriceSearch} from './ihg-price-flow.js';
import {ihgPrepareVersion,validIhgPrepareRequest,validIhgPrepareResult,emptyIhgPrepareResult,type IhgPrepareRequest} from './ihg-prepare-protocol.js';
import {performIhgPrepareRecovery} from './ihg-prepare-flow.js';
import {hiltonPrepareVersion,validHiltonPrepareRequest,validHiltonPrepareResult,emptyHiltonPrepareResult,type HiltonPrepareRequest} from './hilton-prepare-protocol.js';
import {performHiltonPrepareRecovery} from './hilton-prepare-flow.js';
import {ihgActivationVersion,validIhgActivationRequest,validIhgActivationResult,emptyIhgActivationResult,type IhgActivationRequest} from './ihg-activation-protocol.js';
import {performIhgSignInActivation} from './ihg-activation-flow.js';
import {discoveryRevision,validDiscoveryRequest,discoveryMatchesRequest,type HotelDiscoveryRequest} from './discovery-protocol.js';
import {performHotelDiscovery,emptyDiscovery} from './discovery-flow.js';
import {marriottDestinationVersion,validMarriottDestinationRequest,marriottDestinationMatchesRequest,emptyMarriottDestination,type MarriottDestinationRequest} from './marriott-destination-protocol.js';
import {performMarriottDestination} from './marriott-destination-flow.js';
import {marriottAccountProofVersion,validMarriottAccountProofCommand,validMarriottAccountProofResult,emptyMarriottAccountProof,type MarriottAccountProofRequest} from './marriott-account-protocol.js';
import {performMarriottAccountProof} from './marriott-account-flow.js';
import {hyattAccountVersion,validHyattAccountRequest,hyattAccountCheckMatches,type HyattAccountRequest} from './hyatt-account-protocol.js';
import {performHyattAccountCheck} from './hyatt-account-flow.js';
import {hyattRecoveryVersion,validHyattRecoveryRequest,hyattRecoveryResultMatches,clearHyattRecoveryCredential,type HyattRecoveryRequest} from './hyatt-recovery-protocol.js';
import {performHyattRecovery} from './hyatt-recovery-flow.js';
import {hyattBootstrapVersion,validHyattBootstrapRequest,hyattBootstrapResultMatches,validHyattFormProbeRequest,hyattFormProbeResultMatches,type HyattBootstrapRequest,type HyattFormProbeRequest} from './hyatt-bootstrap-protocol.js';
import {performHyattBootstrap,performHyattFormProbe} from './hyatt-bootstrap-flow.js';
import {validDiscoveryRequest as validLegacyDiscovery,discoveryMatchesRequest as legacyDiscoveryMatches,type HotelDiscoveryRequest as LegacyDiscoveryRequest} from './discovery-protocol-v1.js';
import {performHotelDiscovery as performLegacyDiscovery,emptyDiscovery as emptyLegacyDiscovery} from './discovery-flow-v1.js';
import {validObservationRequest,observationMatchesRequest,type HiltonObservationRequest} from './observation-protocol.js';
import {performHiltonObservation,emptyObservation} from './observation-flow.js';
import {exactKeys} from '../protocol.js';
import {validHotelBridgeWake} from './bridge-wakeup-protocol.js';
import {ihgAccountVersion,hotelCapabilities,hotelProtocolVersion,validHotelRequest,type HotelAccountRequest} from './protocol.js';
import {performHotelAccount} from './flow.js';
import type {HotelBrowserApi} from './tabs.js';
const validAnyDiscoveryRequest=(request:unknown):request is HotelDiscoveryRequest|LegacyDiscoveryRequest=>validDiscoveryRequest(request)||validLegacyDiscovery(request);
const anyDiscoveryMatchesRequest=(result:unknown,request:HotelDiscoveryRequest|LegacyDiscoveryRequest)=>validLegacyDiscovery(request)?legacyDiscoveryMatches(result,request):discoveryMatchesRequest(result,request);
const emptyAnyDiscovery=(request:HotelDiscoveryRequest|LegacyDiscoveryRequest,outcome:'site-changed'|'browser-required')=>validLegacyDiscovery(request)?emptyLegacyDiscovery(request,outcome):emptyDiscovery(request,outcome);
declare function importScripts(...urls:string[]):void;
declare const BRIDGE:{url:string;token:string};
type Event<T>={addListener(callback:T):void};
declare const chrome:HotelBrowserApi & {
 storage:{local:InstallationStorage};
 runtime:HotelBrowserApi['runtime']&{id:string;onInstalled:Event<()=>void>;onStartup:Event<()=>void>;getContexts?(filter:{contextTypes:['OFFSCREEN_DOCUMENT'];documentUrls:[string]}):Promise<unknown[]>};
 action:{setBadgeText(value:{text:string}):Promise<void>};
 alarms:{get(name:string):Promise<unknown>;create(name:string,options:{periodInMinutes:number}|{when:number}):Promise<void>;clear(name:string):Promise<boolean>;onAlarm:Event<(alarm:{name:string})=>void>};
 offscreen?:{createDocument(options:{url:string;reasons:['WORKERS'];justification:string}):Promise<void>};
};
importScripts('config.js');
let socket:WebSocket|undefined,heartbeat:ReturnType<typeof setInterval>|undefined;
let ready=false,fastReconnect=0;
let readInstallation:(()=>Promise<string>)|undefined;
type Operation={id:string;controller:AbortController};
type HotelRequest=IhgOwnershipRequest|HyattAccountRequest|HyattRecoveryRequest|HyattBootstrapRequest|HyattFormProbeRequest|MarriottAccountProofRequest|HyattRoomQuotesRequest|HyattPublicPriceRequest|HyattNativeSearchRequest|MarriottPublicPriceRequest|MarriottNativeSearchRequest|MarriottDestinationRequest|HotelStaticCacheRequest|HotelAccountRequest|HiltonObservationRequest|HotelDiscoveryRequest|LegacyDiscoveryRequest|HiltonPriceRequest|IhgPriceRequest|IhgPrepareRequest|HiltonPrepareRequest|IhgActivationRequest|HotelRecoveryRequest|MarriottRecoveryOperation;
let active:Operation|undefined;
let creatingWakeup:Promise<void>|undefined;
const badge=(text:string)=>{void chrome.action.setBadgeText({text}).catch(()=>{});};
const clearRequestCredential=(request:unknown)=>{if(request&&typeof request==='object'&&(request as {source?:unknown}).source==='hyatt')clearHyattRecoveryCredential(request);else clearRecoveryCredential(request);};
// Parse the socket frame synchronously elsewhere. This async function never retains
// the raw frame/event string while waiting for a human verification step.
async function dispatch(current:WebSocket,operation:Operation,request:HotelRequest):Promise<void>{
 const scope={source:request.source,profile:request.profile};
 // Classify before the flow clears credential fields, which would invalidate the shape.
 const bootstrap=validHyattBootstrapRequest(request),formProbe=validHyattFormProbeRequest(request),ownership=validIhgOwnershipRequest(request);
 const recoveryScope=validMarriottRecoveryOperation(request)?{source:'marriott' as const,profile:request.profile,salt:request.salt,...(request.action==='probe-form'?{probe:true as const}:{})}:validHotelRecoveryRequest(request)?{source:request.source,profile:request.profile,expected:{...request.expected}}:undefined;
 const notify=(event:'login-required'|'account-confirmation'|'verification-ready')=>{
  if(event==='verification-ready')clearRequestCredential(request);
  if(socket!==current||current.readyState!==WebSocket.OPEN)throw new Error('disconnected');
  current.send(JSON.stringify({type:'hotel-progress',id:operation.id,...scope,event}));badge('USER');
 };
 try{
  // Credential-free, read-only ownership inspection: no tab work, nothing to clean up.
  const outcome=ownership?((request as IhgOwnershipRequest).target==='recovery-preflight'?await performIhgRecoveryPreflight(request as IhgOwnershipRequest,chrome,operation.controller.signal):{result:await inspectIhgOwnership(chrome,request as IhgOwnershipRequest).then(value=>({status:'ownership' as const,ownership:value}),()=>({status:'site-changed' as const})),cleanupComplete:true}):bootstrap?await performHyattBootstrap(request as HyattBootstrapRequest,chrome,operation.controller.signal):formProbe?await performHyattFormProbe(request as HyattFormProbeRequest,chrome,operation.controller.signal):validHyattRecoveryRequest(request)?await performHyattRecovery(request,chrome,operation.controller.signal,notify):validHyattAccountRequest(request)?await performHyattAccountCheck(request,chrome,operation.controller.signal,notify):validMarriottAccountProofCommand(request)?await performMarriottAccountProof(request,chrome,operation.controller.signal).then(result=>({result,cleanupComplete:result.cleanupComplete})):validHyattRoomQuotesRequest(request)?await performHyattRoomQuotes(request,chrome,operation.controller.signal):validHyattPublicPriceRequest(request)?await performHyattPublicPriceSearch(request,chrome,operation.controller.signal):validHyattNativeSearchRequest(request)?await performHyattNativeSearch(request,chrome,operation.controller.signal):validMarriottPublicPriceRequest(request)?await performMarriottPublicPriceSearch(request,chrome,operation.controller.signal):validMarriottNativeSearchRequest(request)?await performMarriottNativeSearch(request,chrome,operation.controller.signal):validMarriottDestinationRequest(request)?await performMarriottDestination(request,chrome,operation.controller.signal):validStaticCacheRequest(request)?await performHotelStaticCache(request,chrome,operation.controller.signal):validHiltonRecoveryRequest(request)?await performHiltonRecovery(request,chrome,operation.controller.signal,notify):validIhgRecoveryRequest(request)?await performIhgRecovery(request,chrome,operation.controller.signal,notify):validMarriottRecoveryOperation(request)?await performMarriottRecovery(request,chrome,operation.controller.signal,notify):
   validHiltonPriceRequest(request)?await performHiltonPriceSearch(request,chrome,operation.controller.signal):
   validIhgPriceRequest(request)?await performIhgPriceSearch(request,chrome,operation.controller.signal):
   validIhgPrepareRequest(request)?await performIhgPrepareRecovery(request,chrome,operation.controller.signal):
   validHiltonPrepareRequest(request)?await performHiltonPrepareRecovery(request,chrome,operation.controller.signal):
   validIhgActivationRequest(request)?await performIhgSignInActivation(request,chrome,operation.controller.signal):
   validLegacyDiscovery(request)?await performLegacyDiscovery(request,chrome,operation.controller.signal):
   validDiscoveryRequest(request)?await performHotelDiscovery(request,chrome,operation.controller.signal):
   validObservationRequest(request)?await performHiltonObservation(request,chrome,operation.controller.signal):
   await performHotelAccount(request as HotelAccountRequest,chrome,operation.controller.signal,notify);
  if(ownership&&!validIhgOwnershipResult(outcome.result,request as IhgOwnershipRequest))outcome.result={status:'site-changed'};
  if(bootstrap&&!hyattBootstrapResultMatches(outcome.result,scope as {source:'hyatt';profile:string}))outcome.result={status:'site-changed'};
  if(formProbe&&!hyattFormProbeResultMatches(outcome.result,{...(scope as {source:'hyatt';profile:string}),...((request as HyattFormProbeRequest).target?{target:(request as HyattFormProbeRequest).target}:{})}))outcome.result={status:'site-changed'};
  if(validHyattRecoveryRequest(request)&&!hyattRecoveryResultMatches(outcome.result,{source:request.source,profile:request.profile,expected:request.expected}))outcome.result={status:'site-changed'};
  if(validHyattAccountRequest(request)&&!hyattAccountCheckMatches(outcome.result,request))outcome.result={status:'site-changed'};
  if(validMarriottAccountProofCommand(request)&&!validMarriottAccountProofResult(outcome.result,request))outcome.result=emptyMarriottAccountProof(request,'invalid-response',outcome.cleanupComplete);
  if(recoveryScope&&!recoveryResultMatchesRequest(outcome.result,recoveryScope))outcome.result={status:'site-changed'};
  if(validHyattRoomQuotesRequest(request)&&!hyattRoomQuotesMatch(outcome.result,request))outcome.result=emptyHyattRoomQuotes(request,outcome.cleanupComplete?'site-changed':'cleanup-failed');
  if(validHyattPublicPriceRequest(request)&&!hyattPublicPricesMatch(outcome.result,request))outcome.result=emptyHyattPublicPrices(request,'site-changed');
  if(validHyattNativeSearchRequest(request)&&!hyattNativeSearchMatches(outcome.result,request))outcome.result=emptyHyattNativeSearch(request,'site-changed');
  if(validMarriottPublicPriceRequest(request)&&!marriottPublicPricesMatch(outcome.result,request))outcome.result=emptyMarriottPublicPrices(request,'site-changed');
  if(validMarriottNativeSearchRequest(request)&&!marriottNativeSearchMatchesRequest(outcome.result,request))outcome.result=emptyMarriottNativeSearch(request,'site-changed');
  if(validMarriottDestinationRequest(request)&&!marriottDestinationMatchesRequest(outcome.result,request))outcome.result=emptyMarriottDestination(request,'site-changed');
  if(validStaticCacheRequest(request)&&!staticCacheMatchesRequest(outcome.result,request))outcome.result=emptyStaticCache(request,'site-changed');
  if(validHiltonPriceRequest(request)&&!priceResultMatchesRequest(outcome.result,request))outcome.result=emptyPriceResult(request,'site-changed');
  if(validIhgPriceRequest(request)&&!ihgPriceResultMatchesRequest(outcome.result,request))outcome.result=emptyIhgPriceResult(request,'site-changed','cleanup');
  if(validIhgPrepareRequest(request)&&!validIhgPrepareResult(outcome.result,request))outcome.result=emptyIhgPrepareResult(outcome.cleanupComplete?'site-changed':'cleanup-failed',request.mode==='sign-out'?'possible':'none');
  if(validHiltonPrepareRequest(request)&&!validHiltonPrepareResult(outcome.result,request))outcome.result=emptyHiltonPrepareResult(outcome.cleanupComplete?'site-changed':'cleanup-failed',request.mode==='sign-out'?'possible':'none');
  // An unknown activation outcome never claims that the native Sign In was not clicked.
  if(validIhgActivationRequest(request)&&!validIhgActivationResult(outcome.result,request))outcome.result=emptyIhgActivationResult(outcome.cleanupComplete?'site-changed':'cleanup-failed','possible');
  if(validAnyDiscoveryRequest(request)&&!anyDiscoveryMatchesRequest(outcome.result,request))outcome.result=emptyAnyDiscovery(request,'site-changed');
  if(validObservationRequest(request)&&!observationMatchesRequest(outcome.result,request))outcome.result=emptyObservation(request,'site-changed');
  if(socket===current&&current.readyState===WebSocket.OPEN)current.send(JSON.stringify({type:'hotel-result',id:operation.id,...scope,...outcome}));
 }catch{
  // Unknown exceptions are never serialized and cannot claim successful cleanup.
  const result=bootstrap||formProbe||ownership||validHyattRecoveryRequest(request)||validHyattAccountRequest(request)?{status:'cleanup-failed'}:validMarriottAccountProofCommand(request)?emptyMarriottAccountProof(request,'cleanup-failed',false):validHyattRoomQuotesRequest(request)?emptyHyattRoomQuotes(request,'cleanup-failed'):validHyattPublicPriceRequest(request)?emptyHyattPublicPrices(request,'site-changed'):validHyattNativeSearchRequest(request)?emptyHyattNativeSearch(request,'site-changed'):validMarriottPublicPriceRequest(request)?emptyMarriottPublicPrices(request,'site-changed'):validMarriottNativeSearchRequest(request)?emptyMarriottNativeSearch(request,'site-changed'):validMarriottDestinationRequest(request)?emptyMarriottDestination(request,'site-changed'):validStaticCacheRequest(request)?emptyStaticCache(request,'site-changed'):validHiltonPriceRequest(request)?emptyPriceResult(request,'site-changed'):validIhgPriceRequest(request)?emptyIhgPriceResult(request,'cleanup-failed','cleanup'):validIhgPrepareRequest(request)?emptyIhgPrepareResult('cleanup-failed',request.mode==='sign-out'?'possible':'none'):validHiltonPrepareRequest(request)?emptyHiltonPrepareResult('cleanup-failed',request.mode==='sign-out'?'possible':'none'):validIhgActivationRequest(request)?emptyIhgActivationResult('cleanup-failed','possible'):validAnyDiscoveryRequest(request)?emptyAnyDiscovery(request,'site-changed'):validObservationRequest(request)?emptyObservation(request,'site-changed'):{status:'site-changed'};
  if(socket===current&&current.readyState===WebSocket.OPEN)current.send(JSON.stringify({type:'hotel-result',id:operation.id,...scope,result,cleanupComplete:false}));
 }finally{clearRequestCredential(request);if(active===operation){active=undefined;badge(ready?'ON':'OFF');}}
}
function connect():void{
 if(socket&&(socket.readyState===WebSocket.OPEN||socket.readyState===WebSocket.CONNECTING))return;
 const endpoint=new URL(BRIDGE.url);
 if(endpoint.protocol!=='ws:'||endpoint.hostname!=='127.0.0.1'||!endpoint.port||endpoint.username||endpoint.password||endpoint.hash||endpoint.search||endpoint.pathname!=='/browser'||!/^[a-f0-9]{64}$/.test(BRIDGE.token)){badge('ERR');return;}
 const current=new WebSocket(BRIDGE.url);socket=current;ready=false;
 current.onopen=()=>{current.send(JSON.stringify({type:'hello',token:BRIDGE.token,version:hotelProtocolVersion,capabilities:hotelCapabilities}));heartbeat=setInterval(()=>{if(current.readyState===WebSocket.OPEN)current.send(JSON.stringify({type:'ping'}));},20000);};
 current.onclose=()=>{if(socket!==current)return;if(ready)fastReconnect=10;clearInterval(heartbeat);heartbeat=undefined;socket=undefined;ready=false;active?.controller.abort();badge('OFF');if(fastReconnect>0){fastReconnect--;setTimeout(connect,500);}};
 current.onerror=()=>badge('OFF');
 current.onmessage=event=>{
  if(socket!==current||typeof event.data!=='string'||event.data.length>40960)return;
  let message:unknown;try{message=JSON.parse(event.data);}catch{return;}
  if(exactKeys(message,['type'])&&message.type==='ready'){ready=true;badge(active?'RUN':'ON');return;}
  if(!ready)return;
  // Installation metadata is accessed only on an explicit host challenge. A
  // probe cannot create, inspect, navigate or close provider tabs.
  if(validInstallationProbe(message)){
   const id=message.id;
   current.send(JSON.stringify({type:'hotel-installation-ack',id,version:installationProtocolVersion}));
   void Promise.resolve().then(()=>{
    readInstallation??=createInstallationReader(chrome.storage.local);
    return readInstallation();
   }).then(installationId=>{
    if(socket===current&&current.readyState===WebSocket.OPEN)current.send(JSON.stringify({type:'hotel-installation',id,version:installationProtocolVersion,installationId}));
   }).catch(()=>badge('ERR'));
   return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-ihg-account-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-ihg-account-version',id:message.id,version:ihgAccountVersion}));return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-ihg-price-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-ihg-price-version',id:message.id,version:ihgPriceVersion}));return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-ihg-prepare-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-ihg-prepare-version',id:message.id,version:ihgPrepareVersion}));return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-hilton-prepare-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-hilton-prepare-version',id:message.id,version:hiltonPrepareVersion}));return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-ihg-activation-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-ihg-activation-version',id:message.id,version:ihgActivationVersion}));return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-marriott-account-proof-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-marriott-account-proof-version',id:message.id,version:marriottAccountProofVersion}));return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-hyatt-account-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-hyatt-account-version',id:message.id,version:hyattAccountVersion}));return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-hyatt-recovery-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-hyatt-recovery-version',id:message.id,version:hyattRecoveryVersion}));return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-hilton-recovery-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-hilton-recovery-version',id:message.id,version:hiltonRecoveryVersion}));return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-hyatt-bootstrap-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-hyatt-bootstrap-version',id:message.id,version:hyattBootstrapVersion}));return;
  }
  // Additive developer feature negotiation leaves the global v11 hello intact
  // for installed credential workers. This message cannot open a provider tab.
  if(exactKeys(message,['type','id'])&&message.type==='hotel-discovery-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-discovery-version',id:message.id,version:discoveryRevision}));return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-marriott-public-price-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-marriott-public-price-version',id:message.id,version:marriottPublicPriceVersion}));return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-hyatt-room-quotes-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-hyatt-room-quotes-version',id:message.id,version:hyattRoomQuotesVersion}));return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-hyatt-public-price-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-hyatt-public-price-version',id:message.id,version:hyattPublicPriceVersion}));return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-hyatt-native-search-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-hyatt-native-search-version',id:message.id,version:hyattNativeSearchVersion}));return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-marriott-native-search-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-marriott-native-search-version',id:message.id,version:marriottNativeSearchVersion}));return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-marriott-destination-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-marriott-destination-version',id:message.id,version:marriottDestinationVersion}));return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-marriott-static-cache-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-marriott-static-cache-version',id:message.id,version:marriottStaticCacheVersion}));return;
  }
  if(exactKeys(message,['type'])&&message.type==='ping'){current.send(JSON.stringify({type:'pong'}));return;}
  if(exactKeys(message,['type','id'])&&message.type==='hotel-cancel'&&message.id===active?.id){active?.controller.abort();return;}
  if(!exactKeys(message,['type','id','request'])||message.type!=='hotel-command'||typeof message.id!=='string'||!/^[a-f0-9]{32}$/.test(message.id)||(!validHyattAccountRequest(message.request)&&!validIhgOwnershipRequest(message.request)&&!validHyattRecoveryRequest(message.request)&&!validHyattBootstrapRequest(message.request)&&!validHyattFormProbeRequest(message.request)&&!validMarriottAccountProofCommand(message.request)&&!validHyattRoomQuotesRequest(message.request)&&!validHyattPublicPriceRequest(message.request)&&!validHyattNativeSearchRequest(message.request)&&!validMarriottPublicPriceRequest(message.request)&&!validMarriottNativeSearchRequest(message.request)&&!validMarriottDestinationRequest(message.request)&&!validStaticCacheRequest(message.request)&&!validHotelRequest(message.request)&&!validObservationRequest(message.request)&&!validAnyDiscoveryRequest(message.request)&&!validHiltonPriceRequest(message.request)&&!validIhgPriceRequest(message.request)&&!validIhgPrepareRequest(message.request)&&!validHiltonPrepareRequest(message.request)&&!validIhgActivationRequest(message.request)&&!validHotelRecoveryRequest(message.request)&&!validMarriottRecoveryOperation(message.request))){
   if(message&&typeof message==='object')clearRequestCredential((message as {request?:unknown}).request);return;
  }
  const {id,request}=message;const scope={source:request.source,profile:request.profile};
  // Do not let a second request claim the current operation's cleanup state.
  if(active){current.send(JSON.stringify({type:'hotel-result',id,...scope,result:validHyattAccountRequest(request)||validHyattRecoveryRequest(request)||validHyattBootstrapRequest(request)||validHyattFormProbeRequest(request)||validIhgOwnershipRequest(request)?{status:'browser-required'}:validMarriottAccountProofCommand(request)?emptyMarriottAccountProof(request,'cleanup-failed',false):validHyattRoomQuotesRequest(request)?emptyHyattRoomQuotes(request,'cleanup-failed'):validHyattPublicPriceRequest(request)?emptyHyattPublicPrices(request,'browser-required'):validHyattNativeSearchRequest(request)?emptyHyattNativeSearch(request,'browser-required'):validMarriottPublicPriceRequest(request)?emptyMarriottPublicPrices(request,'browser-required'):validMarriottNativeSearchRequest(request)?emptyMarriottNativeSearch(request,'browser-required'):validMarriottDestinationRequest(request)?emptyMarriottDestination(request,'browser-required'):validStaticCacheRequest(request)?emptyStaticCache(request,'browser-required'):validHiltonPriceRequest(request)?emptyPriceResult(request,'browser-required'):validIhgPriceRequest(request)?emptyIhgPriceResult(request,'browser-required','initialization'):validIhgPrepareRequest(request)?emptyIhgPrepareResult('browser-required'):validHiltonPrepareRequest(request)?emptyHiltonPrepareResult('browser-required'):validIhgActivationRequest(request)?emptyIhgActivationResult('browser-required'):validAnyDiscoveryRequest(request)?emptyAnyDiscovery(request,'browser-required'):validObservationRequest(request)?emptyObservation(request,'browser-required'):{status:'browser-required'},cleanupComplete:false}));clearRequestCredential(request);return;}
  const operation={id,controller:new AbortController()};active=operation;badge('RUN');
  void dispatch(current,operation,request);
 };
}
async function ensureBridgeWakeup():Promise<void>{
 if(!chrome.offscreen||!chrome.runtime.getContexts)return;
 if(creatingWakeup)return creatingWakeup;
 creatingWakeup=(async()=>{
  const path='bridge-wakeup.html',url=chrome.runtime.getURL(path);
  const contexts=await chrome.runtime.getContexts!({contextTypes:['OFFSCREEN_DOCUMENT'],documentUrls:[url]});
  if(!contexts.length)await chrome.offscreen!.createDocument({url:path,reasons:['WORKERS'],justification:'Run a hidden worker that detects the per-operation localhost hotel bridge without opening a tab.'});
 })();
 try{await creatingWakeup;}finally{creatingWakeup=undefined;}
}
async function activate(){
 connect();
 if(!await chrome.alarms.get('hotel-reconnect'))await chrome.alarms.create('hotel-reconnect',{periodInMinutes:0.5});
 await ensureBridgeWakeup();
}
chrome.tabs?.onCreated?.addListener(tab=>{void trackIhgHumanTabCreated(chrome,tab).catch(()=>{});});
chrome.runtime.onMessage.addListener((message,sender)=>{
 if(validHotelBridgeWake(message)&&sender.id===chrome.runtime.id&&sender.url===chrome.runtime.getURL('bridge-wakeup.html'))connect();
});
chrome.runtime.onInstalled.addListener(()=>{void activate().catch(()=>badge('ERR'));});
chrome.runtime.onStartup.addListener(()=>{void activate().catch(()=>badge('ERR'));});
chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name==='hotel-reconnect')void activate().catch(()=>{});});
void activate().catch(()=>badge('ERR'));
