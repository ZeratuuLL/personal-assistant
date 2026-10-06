import {hotelBridgeConfigureType,validHotelBridgeWake} from './bridge-wakeup-protocol.js';

declare const BRIDGE:{url:string};
declare const chrome:{runtime:{sendMessage(value:unknown):Promise<unknown>}};
const bridge=new Worker('bridge-wakeup-worker.js');
bridge.addEventListener('message',event=>{if(validHotelBridgeWake(event.data))void chrome.runtime.sendMessage(event.data).catch(()=>{});});
bridge.postMessage({type:hotelBridgeConfigureType,address:BRIDGE.url});
