import {readHotelDevelopmentConnection,hotelBrowserError} from './browser-connection.js';
import {readMarriottPublicRoute,type MarriottPublicRoute} from './marriott-public-route.js';
import {Sessions,validate} from './session.js';
import {HotelError} from './errors.js';
import type {Connection} from '../../browser-extension/src/install.js';

export interface MarriottAccountLockContext {
 targetDirectory:string;
 transportDirectory:string;
 route:MarriottPublicRoute;
 connection:Connection;
}

/// Account operations lock the Marriott target first and its explicit Hilton
/// transport second. Both locks remain held through the caller's complete
/// operation, including authenticated search and its final account proof.
export async function withMarriottAccountLocks<T>(profile:string,work:(context:MarriottAccountLockContext)=>Promise<T>,sessions=new Sessions()):Promise<T>{
 validate('marriott',profile);
 return sessions.locked('marriott',profile,async targetDirectory=>{
  const route=readMarriottPublicRoute(profile,sessions);
  return sessions.locked(route.transport.source,route.transport.profile,async transportDirectory=>{
   const current=readMarriottPublicRoute(profile,sessions);
   if(JSON.stringify(current)!==JSON.stringify(route))throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
   let connection:Connection;
   try{connection=readHotelDevelopmentConnection(transportDirectory,route.transport.source,route.transport.profile);}
   catch(error){throw hotelBrowserError(error);}
   return work({targetDirectory,transportDirectory,route,connection});
  });
 });
}
