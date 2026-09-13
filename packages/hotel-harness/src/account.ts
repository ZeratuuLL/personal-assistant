import path from 'node:path';
import type {Page} from 'playwright-core';
import {accountBrowserDirectory,accountMatches,bindingProvenance,readAccountBinding,type AccountBinding} from '../../flight-harness/src/account-binding.js';
import {HotelError} from './errors.js';
import {hotelProvider} from './providers/registry.js';
import type {HotelSource} from './sources.js';
export function hotelBinding(directory:string,profile:string,source:HotelSource='ihg'):AccountBinding{
 try{const binding=readAccountBinding(directory,source,profile);if(!binding)throw new HotelError('IDENTITY_UNVERIFIED');return binding;}
 catch(error){if(error instanceof HotelError)throw error;throw new HotelError('PROFILE_MISMATCH');}
}
export function hotelBrowser(directory:string,profile:string,provenance?:string,source:HotelSource='ihg'):string{
 const binding=hotelBinding(directory,profile,source);
 if(provenance&&bindingProvenance(binding)!==provenance)throw new HotelError('PROFILE_MISMATCH');
 return accountBrowserDirectory(directory,binding.browserSubdir);
}
// Repair the selected account session; only an unbound imported profile uses browser/.
export function hotelPreparationBrowser(directory:string,profile:string,source:HotelSource='ihg'):string{
 try{return hotelBrowser(directory,profile,undefined,source);}
 catch(error){if(error instanceof HotelError&&error.code==='IDENTITY_UNVERIFIED')return path.join(directory,'browser');throw error;}
}
export async function verifyHotelAccount(page:Page,directory:string,profile:string,provenance?:string,source:HotelSource='ihg'):Promise<void>{
 const binding=hotelBinding(directory,profile,source);
 if(provenance&&bindingProvenance(binding)!==provenance)throw new HotelError('PROFILE_MISMATCH');
 const provider=hotelProvider(source);
 const identity=await provider.readIdentity(page);
 if(!identity)throw new HotelError(await provider.sessionState(page)==='signed-out'?'SIGNED_OUT':'SESSION_UNKNOWN');
 if(!accountMatches(binding,identity))throw new HotelError('IDENTITY_MISMATCH');
}
export {bindingProvenance};
