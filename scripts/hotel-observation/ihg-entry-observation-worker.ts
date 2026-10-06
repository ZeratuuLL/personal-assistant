import {createInstallationReader,type InstallationStorage} from '../../packages/browser-extension/src/hotel/installation.js';
import {validInstallationProbe} from '../../packages/browser-extension/src/hotel/installation-protocol.js';
import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import type {HotelBrowserApi} from '../../packages/browser-extension/src/hotel/tabs.js';
import {parseIhgEntryObservationRun,performIhgEntryObservation,validIhgEntryObservationResult} from './ihg-entry-observation-flow.js';
declare function importScripts(...urls:string[]):void;
declare const BRIDGE:{url:string;token:string};
declare const chrome:HotelBrowserApi & {storage:{local:InstallationStorage}};
importScripts('config.js');
const endpoint=new URL(BRIDGE.url);
if(endpoint.protocol!=='ws:'||endpoint.hostname!=='127.0.0.1'||!endpoint.port||endpoint.pathname!=='/browser'||endpoint.username||endpoint.password||endpoint.hash||endpoint.search||!/^[a-f0-9]{64}$/.test(BRIDGE.token))throw Error('Invalid diagnostic connection');
const readInstallation=createInstallationReader(chrome.storage.local);let used=false,attempts=0,active:AbortController|undefined;
function connect(){
 if(used||++attempts>120)return;const ws=new WebSocket(BRIDGE.url);let ready=false;const heartbeat=setInterval(()=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'probe-ping'}));},20000);
 ws.onopen=()=>ws.send(JSON.stringify({type:'hotel-ihg-entry-observation-hello',version:1,token:BRIDGE.token}));
 ws.onclose=()=>{clearInterval(heartbeat);active?.abort();if(!used)setTimeout(connect,500);};ws.onerror=()=>{};
 ws.onmessage=event=>{if(typeof event.data!=='string'||event.data.length>4096)return;let message:unknown;try{message=JSON.parse(event.data);}catch{return;}
  if(exactKeys(message,['type'])&&message.type==='probe-ready'){ready=true;return;}if(exactKeys(message,['type'])&&message.type==='probe-cancel'){active?.abort();return;}
  if(ready&&!used&&validInstallationProbe(message)){void readInstallation().then(installationId=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'hotel-installation',id:message.id,version:1,installationId}));}).catch(()=>{});return;}
  const run=ready&&!used?parseIhgEntryObservationRun(message):null;if(!run)return;
  used=true;active=new AbortController();const {request,id}=run;
  void performIhgEntryObservation(request,chrome,active.signal).then(result=>{if(!validIhgEntryObservationResult(result,request))throw Error('Invalid diagnostic result');if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'probe-result',id,result}));}).catch(()=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'probe-error',id}));}).finally(()=>{active=undefined;clearInterval(heartbeat);});
 };
}
connect();
