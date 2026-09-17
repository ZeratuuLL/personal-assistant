import {hyattNativeSearchVersion,validHyattNativeSearchRequest,hyattNativeSearchMatches,emptyHyattNativeSearch,type HyattNativeSearchRequest} from './hyatt-native-search-protocol.js';
import {performHyattNativeSearch} from './hyatt-native-search-flow.js';
import {marriottPublicPriceVersion,marriottPublicPriceLimit,validMarriottPublicPriceRequest,marriottPublicPricesMatch,emptyMarriottPublicPrices,type MarriottPublicPriceRequest,type MarriottPublicPriceResult} from './marriott-public-price-protocol.js';
import {performMarriottPublicPriceSearch} from './marriott-public-price-flow.js';
import {marriottNativeSearchVersion,validMarriottNativeSearchRequest,marriottNativeSearchMatchesRequest,emptyMarriottNativeSearch,type MarriottNativeSearchRequest} from './marriott-native-search-protocol.js';
import {performMarriottNativeSearch} from './marriott-native-search-flow.js';
import {marriottStaticCacheVersion,validStaticCacheRequest,staticCacheMatchesRequest,emptyStaticCache,type HotelStaticCacheRequest} from './static-cache-protocol.js';
import {performHotelStaticCache} from './static-cache-flow.js';
import {validHiltonRecoveryRequest,recoveryResultMatchesRequest,clearRecoveryCredential,type HiltonRecoveryRequest} from './recovery-protocol.js';
import {performHiltonRecovery} from './recovery-flow.js';
import {validHiltonPriceRequest,priceResultMatchesRequest,type HiltonPriceRequest} from './price-protocol.js';
import {performHiltonPriceSearch,emptyPriceResult} from './price-flow.js';
import {discoveryRevision,validDiscoveryRequest,discoveryMatchesRequest,type HotelDiscoveryRequest} from './discovery-protocol.js';
import {performHotelDiscovery,emptyDiscovery} from './discovery-flow.js';
import {marriottDestinationVersion,validMarriottDestinationRequest,marriottDestinationMatchesRequest,emptyMarriottDestination,type MarriottDestinationRequest} from './marriott-destination-protocol.js';
import {performMarriottDestination} from './marriott-destination-flow.js';
import {validDiscoveryRequest as validLegacyDiscovery,discoveryMatchesRequest as legacyDiscoveryMatches,type HotelDiscoveryRequest as LegacyDiscoveryRequest} from './discovery-protocol-v1.js';
import {performHotelDiscovery as performLegacyDiscovery,emptyDiscovery as emptyLegacyDiscovery} from './discovery-flow-v1.js';
import {validObservationRequest,observationMatchesRequest,type HiltonObservationRequest} from './observation-protocol.js';
import {performHiltonObservation,emptyObservation} from './observation-flow.js';
import {exactKeys} from '../protocol.js';
import {hotelCapabilities,hotelProtocolVersion,validHotelRequest,type HotelAccountRequest} from './protocol.js';
import {performHotelAccount} from './flow.js';
import type {HotelBrowserApi} from './tabs.js';
const validAnyDiscoveryRequest=(request:unknown):request is HotelDiscoveryRequest|LegacyDiscoveryRequest=>validDiscoveryRequest(request)||validLegacyDiscovery(request);
const anyDiscoveryMatchesRequest=(result:unknown,request:HotelDiscoveryRequest|LegacyDiscoveryRequest)=>validLegacyDiscovery(request)?legacyDiscoveryMatches(result,request):discoveryMatchesRequest(result,request);
const emptyAnyDiscovery=(request:HotelDiscoveryRequest|LegacyDiscoveryRequest,outcome:'site-changed'|'browser-required')=>validLegacyDiscovery(request)?emptyLegacyDiscovery(request,outcome):emptyDiscovery(request,outcome);
declare function importScripts(...urls:string[]):void;
declare const BRIDGE:{url:string;token:string};
type Event<T>={addListener(callback:T):void};
declare const chrome:HotelBrowserApi & {
 runtime:HotelBrowserApi['runtime']&{onInstalled:Event<()=>void>;onStartup:Event<()=>void>};
 action:{setBadgeText(value:{text:string}):Promise<void>};
 alarms:{get(name:string):Promise<unknown>;create(name:string,options:{periodInMinutes:number}):Promise<void>;onAlarm:Event<(alarm:{name:string})=>void>};
};
importScripts('config.js');
let socket:WebSocket|undefined,heartbeat:ReturnType<typeof setInterval>|undefined;
let ready=false,fastReconnect=0;
type Operation={id:string;controller:AbortController};
type HotelRequest=HyattNativeSearchRequest|MarriottPublicPriceRequest|MarriottNativeSearchRequest|MarriottDestinationRequest|HotelStaticCacheRequest|HotelAccountRequest|HiltonObservationRequest|HotelDiscoveryRequest|LegacyDiscoveryRequest|HiltonPriceRequest|HiltonRecoveryRequest;
let active:Operation|undefined;
const badge=(text:string)=>{void chrome.action.setBadgeText({text}).catch(()=>{});};
// Parse the socket frame synchronously elsewhere. This async function never retains
// the raw frame/event string while waiting for a human verification step.
async function dispatch(current:WebSocket,operation:Operation,request:HotelRequest):Promise<void>{
 const scope={source:request.source,profile:request.profile};
 const recoveryScope=request.action==='recover'?{...scope,source:'hilton' as const,expected:{...request.expected}}:undefined;
 const notify=(event:'login-required'|'account-confirmation'|'verification-ready')=>{
  if(event==='verification-ready')clearRecoveryCredential(request);
  if(socket!==current||current.readyState!==WebSocket.OPEN)throw new Error('disconnected');
  current.send(JSON.stringify({type:'hotel-progress',id:operation.id,...scope,event}));badge('USER');
 };
 try{
  const outcome=validHyattNativeSearchRequest(request)?await performHyattNativeSearch(request,chrome,operation.controller.signal):validMarriottPublicPriceRequest(request)?await performMarriottPublicPriceSearch(request,chrome,operation.controller.signal):validMarriottNativeSearchRequest(request)?await performMarriottNativeSearch(request,chrome,operation.controller.signal):validMarriottDestinationRequest(request)?await performMarriottDestination(request,chrome,operation.controller.signal):validStaticCacheRequest(request)?await performHotelStaticCache(request,chrome,operation.controller.signal):validHiltonRecoveryRequest(request)?await performHiltonRecovery(request,chrome,operation.controller.signal,notify):
   validHiltonPriceRequest(request)?await performHiltonPriceSearch(request,chrome,operation.controller.signal):
   validLegacyDiscovery(request)?await performLegacyDiscovery(request,chrome,operation.controller.signal):
   validDiscoveryRequest(request)?await performHotelDiscovery(request,chrome,operation.controller.signal):
   validObservationRequest(request)?await performHiltonObservation(request,chrome,operation.controller.signal):
   await performHotelAccount(request as HotelAccountRequest,chrome,operation.controller.signal,notify);
  if(recoveryScope&&!recoveryResultMatchesRequest(outcome.result,recoveryScope))outcome.result={status:'site-changed'};
  if(validHyattNativeSearchRequest(request)&&!hyattNativeSearchMatches(outcome.result,request))outcome.result=emptyHyattNativeSearch(request,'site-changed');
  if(validMarriottPublicPriceRequest(request)&&!marriottPublicPricesMatch(outcome.result,request))outcome.result=emptyMarriottPublicPrices(request,'site-changed');
  if(validMarriottNativeSearchRequest(request)&&!marriottNativeSearchMatchesRequest(outcome.result,request))outcome.result=emptyMarriottNativeSearch(request,'site-changed');
  if(validMarriottDestinationRequest(request)&&!marriottDestinationMatchesRequest(outcome.result,request))outcome.result=emptyMarriottDestination(request,'site-changed');
  if(validStaticCacheRequest(request)&&!staticCacheMatchesRequest(outcome.result,request))outcome.result=emptyStaticCache(request,'site-changed');
  if(validHiltonPriceRequest(request)&&!priceResultMatchesRequest(outcome.result,request))outcome.result=emptyPriceResult(request,'site-changed');
  if(validAnyDiscoveryRequest(request)&&!anyDiscoveryMatchesRequest(outcome.result,request))outcome.result=emptyAnyDiscovery(request,'site-changed');
  if(validObservationRequest(request)&&!observationMatchesRequest(outcome.result,request))outcome.result=emptyObservation(request,'site-changed');
  if(socket===current&&current.readyState===WebSocket.OPEN)current.send(JSON.stringify({type:'hotel-result',id:operation.id,...scope,...outcome}));
 }catch{
  // Unknown exceptions are never serialized and cannot claim successful cleanup.
  const result=validHyattNativeSearchRequest(request)?emptyHyattNativeSearch(request,'site-changed'):validMarriottPublicPriceRequest(request)?emptyMarriottPublicPrices(request,'site-changed'):validMarriottNativeSearchRequest(request)?emptyMarriottNativeSearch(request,'site-changed'):validMarriottDestinationRequest(request)?emptyMarriottDestination(request,'site-changed'):validStaticCacheRequest(request)?emptyStaticCache(request,'site-changed'):validHiltonPriceRequest(request)?emptyPriceResult(request,'site-changed'):validAnyDiscoveryRequest(request)?emptyAnyDiscovery(request,'site-changed'):validObservationRequest(request)?emptyObservation(request,'site-changed'):{status:'site-changed'};
  if(socket===current&&current.readyState===WebSocket.OPEN)current.send(JSON.stringify({type:'hotel-result',id:operation.id,...scope,result,cleanupComplete:false}));
 }finally{clearRecoveryCredential(request);if(active===operation){active=undefined;badge(ready?'ON':'OFF');}}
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
  // Additive developer feature negotiation leaves the global v11 hello intact
  // for installed credential workers. This message cannot open a provider tab.
  if(exactKeys(message,['type','id'])&&message.type==='hotel-discovery-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-discovery-version',id:message.id,version:discoveryRevision}));return;
  }
  if(exactKeys(message,['type','id'])&&message.type==='hotel-marriott-public-price-version'&&typeof message.id==='string'&&/^[a-f0-9]{32}$/.test(message.id)){
   current.send(JSON.stringify({type:'hotel-marriott-public-price-version',id:message.id,version:marriottPublicPriceVersion}));return;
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
  if(!exactKeys(message,['type','id','request'])||message.type!=='hotel-command'||typeof message.id!=='string'||!/^[a-f0-9]{32}$/.test(message.id)||(!validHyattNativeSearchRequest(message.request)&&!validMarriottPublicPriceRequest(message.request)&&!validMarriottNativeSearchRequest(message.request)&&!validMarriottDestinationRequest(message.request)&&!validStaticCacheRequest(message.request)&&!validHotelRequest(message.request)&&!validObservationRequest(message.request)&&!validAnyDiscoveryRequest(message.request)&&!validHiltonPriceRequest(message.request)&&!validHiltonRecoveryRequest(message.request))){
   if(message&&typeof message==='object')clearRecoveryCredential((message as {request?:unknown}).request);return;
  }
  const {id,request}=message;const scope={source:request.source,profile:request.profile};
  // Do not let a second request claim the current operation's cleanup state.
  if(active){current.send(JSON.stringify({type:'hotel-result',id,...scope,result:validHyattNativeSearchRequest(request)?emptyHyattNativeSearch(request,'browser-required'):validMarriottPublicPriceRequest(request)?emptyMarriottPublicPrices(request,'browser-required'):validMarriottNativeSearchRequest(request)?emptyMarriottNativeSearch(request,'browser-required'):validMarriottDestinationRequest(request)?emptyMarriottDestination(request,'browser-required'):validStaticCacheRequest(request)?emptyStaticCache(request,'browser-required'):validHiltonPriceRequest(request)?emptyPriceResult(request,'browser-required'):validAnyDiscoveryRequest(request)?emptyAnyDiscovery(request,'browser-required'):validObservationRequest(request)?emptyObservation(request,'browser-required'):{status:'browser-required'},cleanupComplete:false}));clearRecoveryCredential(request);return;}
  const operation={id,controller:new AbortController()};active=operation;badge('RUN');
  void dispatch(current,operation,request);
 };
}
async function activate(){if(!await chrome.alarms.get('hotel-reconnect'))await chrome.alarms.create('hotel-reconnect',{periodInMinutes:0.5});connect();}
chrome.runtime.onInstalled.addListener(()=>{void activate().catch(()=>badge('ERR'));});
chrome.runtime.onStartup.addListener(()=>{void activate().catch(()=>badge('ERR'));});
chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name==='hotel-reconnect')connect();});
void activate().catch(()=>badge('ERR'));
