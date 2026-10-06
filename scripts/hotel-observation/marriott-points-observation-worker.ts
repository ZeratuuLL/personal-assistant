// Temporary diagnostic entry point. Never included in the ordinary Hotels build.
import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {validMarriottPointsObservationRequest} from './marriott-points-observation-protocol.js';
import type {HotelBrowserApi} from '../../packages/browser-extension/src/hotel/tabs.js';
import {performMarriottPointsObservation} from './marriott-points-observation-flow.js';
import {validMarriottPointsObservationResult} from './marriott-points-observation-protocol.js';
declare function importScripts(...urls:string[]):void;
declare const BRIDGE:{url:string;token:string};
declare const chrome:HotelBrowserApi;
importScripts('config.js');
const endpoint=new URL(BRIDGE.url);
if(endpoint.protocol!=='ws:'||endpoint.hostname!=='127.0.0.1'||!endpoint.port||endpoint.pathname!=='/browser'||endpoint.username||endpoint.password||endpoint.hash||endpoint.search||!/^[a-f0-9]{64}$/.test(BRIDGE.token))throw Error('Invalid diagnostic connection');
let socket:WebSocket|undefined,active:AbortController|undefined,used=false,attempts=0;
function connect(){
 if(used||++attempts>120)return;
 const ws=new WebSocket(BRIDGE.url);socket=ws;let ready=false;
 const heartbeat=setInterval(()=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'probe-ping'}));},20000);
 ws.onopen=()=>ws.send(JSON.stringify({type:'marriott-points-observation-hello',version:1,token:BRIDGE.token}));
 ws.onclose=()=>{clearInterval(heartbeat);active?.abort();if(socket===ws&&!used)setTimeout(connect,500);};
 ws.onerror=()=>{};
 ws.onmessage=event=>{
  if(typeof event.data!=='string'||event.data.length>4096)return;
  let message:unknown;try{message=JSON.parse(event.data);}catch{return;}
  if(exactKeys(message,['type'])&&message.type==='probe-ready'){ready=true;return;}
  if(exactKeys(message,['type'])&&message.type==='probe-cancel'){active?.abort();return;}
  if(!ready||used||!exactKeys(message,['type','id','source','profile','query'])||message.type!=='probe-run'||typeof message.id!=='string'||!/^[a-f0-9]{32}$/.test(message.id)||message.source!=='marriott'||typeof message.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(message.profile)||!validMarriottPointsObservationRequest({source:message.source,profile:message.profile,query:message.query,nonce:message.id}))return;
  used=true;active=new AbortController();
  const request={source:'marriott' as const,profile:message.profile,query:message.query as import('./marriott-points-observation-protocol.js').MarriottPointsObservationQuery,nonce:message.id},id=message.id;
  void performMarriottPointsObservation(request,chrome,active.signal).then(result=>{
   if(!validMarriottPointsObservationResult(result,request))throw Error('Invalid diagnostic result');
   if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'probe-result',id,result}));
  }).catch(()=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'probe-error',id}));}).finally(()=>{active=undefined;clearInterval(heartbeat);});
 };
}
connect();
