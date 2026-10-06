import {localBridgeAvailable} from '../local-bridge-probe.js';
import {hotelBridgeWakeType,shouldWakeHotelBridge,validHotelBridgeConfigure} from './bridge-wakeup-protocol.js';

type WorkerScope={addEventListener(type:'message',listener:(event:MessageEvent<unknown>)=>void):void;postMessage(value:unknown):void};
const scope=globalThis as unknown as WorkerScope;
let address:string|undefined,available=false,timer:ReturnType<typeof setTimeout>|undefined,running=false;

async function poll():Promise<void>{
 if(running||!address)return;running=true;
 try{
  const current=await localBridgeAvailable(address);
  if(shouldWakeHotelBridge(available,current))scope.postMessage({type:hotelBridgeWakeType});
  available=current;
 }finally{running=false;clearTimeout(timer);timer=setTimeout(()=>{void poll();},1000);}
}

scope.addEventListener('message',event=>{
 if(!validHotelBridgeConfigure(event.data))return;
 address=event.data.address;available=false;clearTimeout(timer);void poll();
});
