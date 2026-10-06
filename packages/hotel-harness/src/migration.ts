import path from 'node:path';
import {Sessions,validate} from './session.js';
import {legacyProfilesRoot} from './legacy-profiles.js';
import {HotelError} from './errors.js';
import {refuseManagedHotelBrowser} from './ordinary-only.js';

// Kept as an explicit refusal for callers of the obsolete public operation.
// Everyday Chrome uses its own session; legacy browser files stay untouched.
export async function migrateHotelProfile(source:string,profile:string,from=legacyProfilesRoot,_store=new Sessions(),
  _processes?:()=>Promise<string>):Promise<void>{
  validate(source,profile);
  if(!path.isAbsolute(from))throw new HotelError('INVALID_INPUT');
  refuseManagedHotelBrowser('managed-profile-copy-disabled');
}
