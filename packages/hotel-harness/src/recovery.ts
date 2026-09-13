import {HotelError} from './errors.js';
import {hotelCredentials} from './credentials.js';
import {Sessions,connect} from './session.js';
import {isHotelSource,hotelSourceCatalog,type HotelSource} from './sources.js';
import {hotelProvider} from './providers/registry.js';

export async function recoverHotel(source:HotelSource,profile:string):Promise<void>;
export async function recoverHotel(profile:string):Promise<void>;
export async function recoverHotel(sourceOrProfile:string,selectedProfile?:string):Promise<void>{
 const source=selectedProfile===undefined?'ihg':sourceOrProfile,profile=selectedProfile??sourceOrProfile;
 if(!isHotelSource(source))throw new HotelError('INVALID_INPUT');
 let mismatch=false,formMissing=false,accessDenied=false;
 try{await hotelCredentials('recover',source,profile,()=>console.error(`${hotelSourceCatalog[source].label} requires human verification in its login page.`),events=>{mismatch=events.includes('account-mismatch');accessDenied=events.includes('hotel-access-denied');formMissing=events.some(event=>event==='hotel-form-unrecognized'||String(event)===`${source}-form-unrecognized`)&&!events.includes('password-form-action');});}
 catch(error){if(mismatch)throw new HotelError('IDENTITY_MISMATCH');if(accessDenied)throw new HotelError('ACCESS_DENIED');if(formMissing)throw new HotelError('LOGIN_FORM_UNRECOGNIZED');throw error;}
}
// Work closes its browser and releases the shared OS lock before recovery.
export function withHotelRecovery<T>(source:HotelSource,profile:string,work:()=>Promise<T>,recover?:()=>Promise<void>):Promise<T>;
export function withHotelRecovery<T>(profile:string,work:()=>Promise<T>,recover?:()=>Promise<void>):Promise<T>;
export async function withHotelRecovery<T>(sourceOrProfile:string,profileOrWork:string|(()=>Promise<T>),workOrRecover?:(()=>Promise<T>)|(()=>Promise<void>),selectedRecover?:()=>Promise<void>):Promise<T>{
 const explicit=typeof profileOrWork==='string';
 const source=explicit?sourceOrProfile:'ihg',profile=explicit?profileOrWork:sourceOrProfile;
 if(!isHotelSource(source))throw new HotelError('INVALID_INPUT');
 const work=(explicit?workOrRecover:profileOrWork) as ()=>Promise<T>;
 const recover=(explicit?selectedRecover:workOrRecover) as (()=>Promise<void>)|undefined;
 try{return await work();}catch(error){
  if(!(error instanceof HotelError)||!['SIGNED_OUT','IDENTITY_UNVERIFIED'].includes(error.code))throw error;
  await (recover??(()=>recoverHotel(source,profile)))();
  try{return await work();}catch(next){
   if(next instanceof HotelError&&['SIGNED_OUT','IDENTITY_UNVERIFIED'].includes(next.code))throw new HotelError('RECOVERY_FAILED');
   throw next;
  }
 }
}
export async function setupHotel(source:HotelSource,profile:string):Promise<void>;
export async function setupHotel(profile:string):Promise<void>;
export async function setupHotel(sourceOrProfile:string,selectedProfile?:string):Promise<void>{
 const source=selectedProfile===undefined?'ihg':sourceOrProfile,profile=selectedProfile??sourceOrProfile;
 if(!isHotelSource(source))throw new HotelError('INVALID_INPUT');
 hotelProvider(source);
 new Sessions().ensure(source,profile);
 const status=await hotelCredentials('status',source,profile);
 if(status==='not-enrolled'){
  console.error(`Enter your ${hotelSourceCatalog[source].label} sign-in in the native Keychain dialog. Credentials stay on this device.`);
  await hotelCredentials('enroll',source,profile);
 }
 await withHotelRecovery(source,profile,()=>connect(source,profile,false,new Sessions(),false,true));
}
