import {createHotelHost,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import {staticCacheConfigurations,type HotelStaticCacheSource,validStaticCacheRequest,staticCacheMatchesRequest,type HotelStaticCacheResult} from '../../browser-extension/src/hotel/static-cache-protocol.js';
import {readHotelDevelopmentConnection,hasHotelConnection,hotelBrowserError} from './browser-connection.js';
import {Sessions,validate} from './session.js';
import {HotelError} from './errors.js';

export async function readHotelStaticCache(source:HotelStaticCacheSource,profile:string,connectionProfile:string,options:{sessions?:Sessions;signal?:AbortSignal;hostFactory?:typeof createHotelHost}={}):Promise<HotelStaticCacheResult>{
 if(process.env.HOTEL_DEV_OBSERVATION!=='1')throw new HotelError('INVALID_SEARCH','development-only');
 if(source!=='hyatt'&&source!=='marriott')throw new HotelError('INVALID_SEARCH','hotel-static-cache-input');
 const request={source,profile,action:staticCacheConfigurations[source].action};
 if(!validStaticCacheRequest(request))throw new HotelError('INVALID_SEARCH','hotel-static-cache-input');
 validate('hilton',connectionProfile);
 const sessions=options.sessions??new Sessions(),controller=new AbortController(),interrupt=()=>controller.abort();
 const signal=options.signal??controller.signal;
 if(!options.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 try{
  if(!hasHotelConnection('hilton',connectionProfile,sessions))throw new HotelError('HOTEL_BROWSER_SETUP_REQUIRED');
  return await sessions.locked('hilton',connectionProfile,async directory=>{
   const connection=readHotelDevelopmentConnection(directory,'hilton',connectionProfile);let host:HotelHost|undefined;
   try{host=await (options.hostFactory??createHotelHost)(connection);await host.wait(signal);const result=await host.cacheAssets(request,signal);if(!staticCacheMatchesRequest(result,request))throw new HotelError('UNEXPECTED_RESPONSE');return result;}
   finally{await host?.close();}
  });
 }catch(error){throw hotelBrowserError(error);}
 finally{if(!options.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}

// Compatibility entry retains the prior Hyatt default and call shape.
export function readHyattStaticCache(profile:string,connectionProfile:string,options:Parameters<typeof readHotelStaticCache>[3]={}){
 return readHotelStaticCache('hyatt',profile,connectionProfile,options);
}
