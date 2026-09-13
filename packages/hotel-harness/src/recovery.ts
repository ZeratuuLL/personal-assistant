import {HotelError} from './errors.js';
import {hotelCredentials} from './credentials.js';
import {Sessions,connect} from './session.js';

export async function recoverHotel(profile:string):Promise<void>{
 let mismatch=false,formMissing=false;
 try{await hotelCredentials('recover',profile,()=>console.error('IHG requires human verification in its login page.'),events=>{mismatch=events.includes('account-mismatch');formMissing=events.includes('ihg-form-unrecognized')&&!events.includes('password-form-action');});}
 catch(error){if(mismatch)throw new HotelError('IDENTITY_MISMATCH');if(formMissing)throw new HotelError('LOGIN_FORM_UNRECOGNIZED');throw error;}
}
// Work closes its browser and releases the shared OS lock before recovery.
export async function withHotelRecovery<T>(profile:string,work:()=>Promise<T>,recover=()=>recoverHotel(profile)):Promise<T>{
 try{return await work();}catch(error){
  if(!(error instanceof HotelError)||!['SIGNED_OUT','IDENTITY_UNVERIFIED'].includes(error.code))throw error;
  await recover();
  try{return await work();}catch(next){
   if(next instanceof HotelError&&['SIGNED_OUT','IDENTITY_UNVERIFIED'].includes(next.code))throw new HotelError('RECOVERY_FAILED');
   throw next;
  }
 }
}
export async function setupHotel(profile:string):Promise<void>{
 new Sessions().ensure('ihg',profile);
 const status=await hotelCredentials('status',profile);
 if(status==='not-enrolled'){
  console.error('Enter your IHG sign-in in the native Keychain dialog. Credentials stay on this device.');
  await hotelCredentials('enroll',profile);
 }
 await withHotelRecovery(profile,()=>connect('ihg',profile,false,new Sessions(),false,true));
}
