import {HotelError} from './errors.js';
import {hotelCredentials} from './credentials.js';
import {Sessions,connect} from './session.js';
import {isHotelSource,hotelSourceCatalog,type HotelSource} from './sources.js';
import {hotelProvider} from './providers/registry.js';
import {connectHotelBrowser} from './browser-connection.js';

export async function recoverHotel(source:HotelSource,profile:string):Promise<void>;
export async function recoverHotel(profile:string):Promise<void>;
export async function recoverHotel(sourceOrProfile:string,selectedProfile?:string):Promise<void>{
 const source=selectedProfile===undefined?'ihg':sourceOrProfile,profile=selectedProfile??sourceOrProfile;
 if(!isHotelSource(source))throw new HotelError('INVALID_INPUT');
 let mismatch=false,formMissing=false,accessDenied=false,extensionFailure:HotelError['code']|undefined,recoveryStep:string|undefined;
 try{await hotelCredentials('recover',source,profile,()=>console.error(`${hotelSourceCatalog[source].label} requires human verification in its login page.`),events=>{
  mismatch=events.includes('account-mismatch');accessDenied=events.includes('hotel-access-denied');formMissing=events.some(event=>event==='hotel-form-unrecognized'||String(event)===`${source}-form-unrecognized`)&&!events.includes('password-form-action');
  if(source==='hilton'){
   recoveryStep=events.filter(event=>event.startsWith('hilton-recovery-')||event.startsWith('hilton-account-')).join(':')||undefined;
   if(events.includes('hotel-cleanup-failed'))extensionFailure='HOTEL_CLEANUP_FAILED';
   else if(events.includes('hotel-budget-insufficient'))extensionFailure='RECOVERY_BUDGET_INSUFFICIENT';
   else if(events.includes('extension-reload-required'))extensionFailure='HOTEL_BROWSER_UPDATE_REQUIRED';
   else if(events.includes('extension-browser-required')||events.includes('extension-connection-required'))extensionFailure='HOTEL_BROWSER_CONNECTION_REQUIRED';
   else if(events.includes('extension-permission-required'))extensionFailure='HOTEL_BROWSER_PERMISSION_REQUIRED';
   else if(events.includes('extension-busy'))extensionFailure='PROFILE_BUSY';
   else if(events.includes('extension-cancelled'))extensionFailure='LOGIN_CANCELLED';
  }
 });}
 catch(error){if(extensionFailure)throw new HotelError(extensionFailure,recoveryStep);if(mismatch)throw new HotelError('IDENTITY_MISMATCH',recoveryStep);if(accessDenied)throw new HotelError('ACCESS_DENIED',recoveryStep);if(formMissing)throw new HotelError('LOGIN_FORM_UNRECOGNIZED',recoveryStep);if(recoveryStep&&error instanceof HotelError)throw new HotelError(error.code,recoveryStep);throw error;}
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
 // Hilton recovery requires the private, validated ordinary-browser context.
 // A generic error code from another caller must not authorize credentials.
 if(source==='hilton')return work();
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
 if(source==='hilton')return connectHotelBrowser(source,profile,'setup');
 hotelProvider(source);
 new Sessions().ensure(source,profile);
 const status=await hotelCredentials('status',source,profile);
 if(status==='not-enrolled'){
  console.error(`Enter your ${hotelSourceCatalog[source].label} sign-in in the native Keychain dialog. Credentials stay on this device.`);
  await hotelCredentials('enroll',source,profile);
 }
 await withHotelRecovery(source,profile,()=>connect(source,profile,false,new Sessions(),false,true));
}
