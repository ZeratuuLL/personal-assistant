import {exactKeys} from '../protocol.js';

export const hotelBridgeWakeType='hotel-bridge-available' as const;
export const hotelBridgeConfigureType='hotel-bridge-configure' as const;
export type HotelBridgeWakeMessage={type:typeof hotelBridgeWakeType};
export type HotelBridgeConfigureMessage={type:typeof hotelBridgeConfigureType;address:string};

export function validHotelBridgeWake(value:unknown):value is HotelBridgeWakeMessage {
 return exactKeys(value,['type'])&&value.type===hotelBridgeWakeType;
}

export function validHotelBridgeConfigure(value:unknown):value is HotelBridgeConfigureMessage {
 if(!exactKeys(value,['type','address'])||value.type!==hotelBridgeConfigureType||typeof value.address!=='string')return false;
 try{const url=new URL(value.address);return url.protocol==='ws:'&&url.hostname==='127.0.0.1'&&!!url.port&&url.pathname==='/browser'&&!url.search&&!url.hash&&!url.username&&!url.password;}
 catch{return false;}
}

export function shouldWakeHotelBridge(previous:boolean,current:boolean):boolean{return current&&!previous;}
