import {validHiltonPriceRequest,priceResultMatchesRequest} from './price-protocol.js';
import {performHiltonPriceSearch,emptyPriceResult} from './price-flow.js';
import {validDiscoveryRequest,discoveryMatchesRequest} from './discovery-protocol.js';
import {performHotelDiscovery,emptyDiscovery} from './discovery-flow.js';
import {validObservationRequest,observationMatchesRequest} from './observation-protocol.js';
import {performHiltonObservation,emptyObservation} from './observation-flow.js';
import {exactKeys} from '../protocol.js';
import {hotelCapabilities,hotelProtocolVersion,validHotelRequest} from './protocol.js';
import {performHotelAccount} from './flow.js';
import type {HotelBrowserApi} from './tabs.js';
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
let active:{id:string;controller:AbortController}|undefined;
const badge=(text:string)=>{void chrome.action.setBadgeText({text}).catch(()=>{});};
function connect():void{
 if(socket&&(socket.readyState===WebSocket.OPEN||socket.readyState===WebSocket.CONNECTING))return;
 const endpoint=new URL(BRIDGE.url);
 if(endpoint.protocol!=='ws:'||endpoint.hostname!=='127.0.0.1'||!endpoint.port||endpoint.username||endpoint.password||endpoint.hash||endpoint.search||endpoint.pathname!=='/browser'||!/^[a-f0-9]{64}$/.test(BRIDGE.token)){badge('ERR');return;}
 const current=new WebSocket(BRIDGE.url);socket=current;ready=false;
 current.onopen=()=>{current.send(JSON.stringify({type:'hello',token:BRIDGE.token,version:hotelProtocolVersion,capabilities:hotelCapabilities}));heartbeat=setInterval(()=>{if(current.readyState===WebSocket.OPEN)current.send(JSON.stringify({type:'ping'}));},20000);};
 current.onclose=()=>{if(socket!==current)return;if(ready)fastReconnect=10;clearInterval(heartbeat);heartbeat=undefined;socket=undefined;ready=false;active?.controller.abort();badge('OFF');if(fastReconnect>0){fastReconnect--;setTimeout(connect,500);}};
 current.onerror=()=>badge('OFF');
 current.onmessage=async event=>{
  if(socket!==current||typeof event.data!=='string'||event.data.length>8192)return;
  let message:unknown;try{message=JSON.parse(event.data);}catch{return;}
  if(exactKeys(message,['type'])&&message.type==='ready'){ready=true;badge(active?'RUN':'ON');return;}
  if(!ready)return;
  if(exactKeys(message,['type'])&&message.type==='ping'){current.send(JSON.stringify({type:'pong'}));return;}
  if(exactKeys(message,['type','id'])&&message.type==='hotel-cancel'&&message.id===active?.id){active?.controller.abort();return;}
  if(!exactKeys(message,['type','id','request'])||message.type!=='hotel-command'||typeof message.id!=='string'||!/^[a-f0-9]{32}$/.test(message.id)||(!validHotelRequest(message.request)&&!validObservationRequest(message.request)&&!validDiscoveryRequest(message.request)&&!validHiltonPriceRequest(message.request)))return;
  const {id,request}=message;const scope={source:request.source,profile:request.profile};
  // Do not let a second request claim the current operation's cleanup state.
  if(active){current.send(JSON.stringify({type:'hotel-result',id,...scope,result:validHiltonPriceRequest(request)?emptyPriceResult(request,'browser-required'):validDiscoveryRequest(request)?emptyDiscovery(request,'browser-required'):validObservationRequest(request)?emptyObservation(request,'browser-required'):{status:'browser-required'},cleanupComplete:false}));return;}
  const operation={id,controller:new AbortController()};active=operation;badge('RUN');
  try{
   const outcome=validHiltonPriceRequest(request)?await performHiltonPriceSearch(request,chrome,operation.controller.signal):validDiscoveryRequest(request)?await performHotelDiscovery(request,chrome,operation.controller.signal):validObservationRequest(request)?await performHiltonObservation(request,chrome,operation.controller.signal):await performHotelAccount(request,chrome,operation.controller.signal,event=>{if(socket!==current||current.readyState!==WebSocket.OPEN)throw new Error('disconnected');current.send(JSON.stringify({type:'hotel-progress',id,...scope,event}));badge('USER');});
   if(validHiltonPriceRequest(request)&&!priceResultMatchesRequest(outcome.result,request))outcome.result=emptyPriceResult(request,'site-changed');
   if(validDiscoveryRequest(request)&&!discoveryMatchesRequest(outcome.result,request))outcome.result=emptyDiscovery(request,'site-changed');
   if(validObservationRequest(request)&&!observationMatchesRequest(outcome.result,request))outcome.result=emptyObservation(request,'site-changed');
   if(socket===current&&current.readyState===WebSocket.OPEN)current.send(JSON.stringify({type:'hotel-result',id,...scope,...outcome}));
  }finally{if(active===operation){active=undefined;badge(ready?'ON':'OFF');}}
 };
}
async function activate(){if(!await chrome.alarms.get('hotel-reconnect'))await chrome.alarms.create('hotel-reconnect',{periodInMinutes:0.5});connect();}
chrome.runtime.onInstalled.addListener(()=>{void activate().catch(()=>badge('ERR'));});
chrome.runtime.onStartup.addListener(()=>{void activate().catch(()=>badge('ERR'));});
chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name==='hotel-reconnect')connect();});
void activate().catch(()=>badge('ERR'));
