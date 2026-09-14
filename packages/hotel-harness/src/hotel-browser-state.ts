import fs from 'node:fs';
import path from 'node:path';
import {privateRead,readDeviceConnection,type Connection} from '../../browser-extension/src/install.js';
import {exactKeys} from '../../browser-extension/src/protocol.js';
import {validProof,type AccountProof} from '../../browser-extension/src/account-protocol.js';
import type {HotelSource} from './sources.js';
import {HotelError} from './errors.js';

// Device-only state readers are shared with the installed credential worker.
// Keep this module independent of Sessions and repository/configuration discovery.
export const hotelSettingsName='hotel.json',hotelBindingName='account.json';
export interface HotelBrowserSettings {version:1;source:'hilton';profile:string;browserSubdir:string}
export interface HotelBrowserBinding extends AccountProof {version:1;source:'hilton';profile:string;extensionId:string;establishedAt:number}
export const hotelConnectionRoot=(directory:string)=>path.join(directory,'.hotel-browser-bridge');
export function invalidHotelBrowserState():never {throw new HotelError('HOTEL_BROWSER_STATE_INVALID');}
export function assertHotelBrowserSource(source:HotelSource):asserts source is 'hilton' {if(source!=='hilton')throw new HotelError('HOTEL_BROWSER_UNSUPPORTED');}
function privateDirectory(directory:string):void {
 const stat=fs.lstatSync(directory,{throwIfNoEntry:false});
 if(!stat?.isDirectory()||stat.isSymbolicLink()||(process.getuid&&stat.uid!==process.getuid())||(process.platform!=='win32'&&(stat.mode&0o077)!==0))invalidHotelBrowserState();
}
export function hotelBrowserDirectory(directory:string,subdir:string):string {
 if(!/^(?:\.hotel-browser-chrome|\.account-session-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}|browser)$/.test(subdir))invalidHotelBrowserState();
 const selected=path.join(directory,subdir);privateDirectory(selected);return selected;
}
export function readHotelBrowserSettings(directory:string,source:HotelSource,profile:string):HotelBrowserSettings {
 assertHotelBrowserSource(source);const root=hotelConnectionRoot(directory);privateDirectory(root);
 let value:unknown;try{value=JSON.parse(privateRead(path.join(root,hotelSettingsName)));}catch{invalidHotelBrowserState();}
 if(!exactKeys(value,['version','source','profile','browserSubdir'])||value.version!==1||value.source!==source||value.profile!==profile||typeof value.browserSubdir!=='string')invalidHotelBrowserState();
 hotelBrowserDirectory(directory,value.browserSubdir);return value as unknown as HotelBrowserSettings;
}
export function readHotelBrowserBinding(directory:string,source:HotelSource,profile:string,connection:Connection):HotelBrowserBinding|undefined {
 assertHotelBrowserSource(source);const root=hotelConnectionRoot(directory);privateDirectory(root);const file=path.join(root,hotelBindingName);
 if(!fs.lstatSync(file,{throwIfNoEntry:false}))return;
 let value:unknown;try{value=JSON.parse(privateRead(file,4096));}catch{invalidHotelBrowserState();}
 if(!exactKeys(value,['version','source','profile','extensionId','establishedAt','salt','identityDigest'])||value.version!==1||value.source!==source||value.profile!==profile||value.extensionId!==connection.extensionId||!Number.isSafeInteger(value.establishedAt)||Number(value.establishedAt)<=0||!validProof({salt:value.salt,identityDigest:value.identityDigest}))invalidHotelBrowserState();
 return value as unknown as HotelBrowserBinding;
}
// The caller holds the normal profile lock (including the native helper's lock).
// These reads never prepare a profile or establish/replace an account binding.
export function readBoundHotelConnection(directory:string,source:HotelSource,profile:string){
 readHotelBrowserSettings(directory,source,profile);
 const connection=readDeviceConnection(hotelConnectionRoot(directory));
 const binding=readHotelBrowserBinding(directory,source,profile,connection);
 if(!binding)throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');
 return {connection,binding};
}
