import {createHotelHost,HotelHostError} from '../../browser-extension/src/hotel/host.js';
import {hyattNativeSearchAction,validHyattNativeSearchRequest,hyattNativeSearchMatches,type HyattNativeSearchResult} from '../../browser-extension/src/hotel/hyatt-native-search-protocol.js';
import {hasHotelConnection,readHotelDevelopmentConnection,hotelBrowserError} from './browser-connection.js';
import {Sessions,validate} from './session.js';
import {HotelError} from './errors.js';
export async function investigateHyattNativeSearch(source:string,profile:string,destination:string,selection:{source:string;profile:string},options:{existingTabId:number;sessions?:Sessions;hostFactory?:typeof createHotelHost;signal?:AbortSignal}):Promise<HyattNativeSearchResult> {
 const request={source,profile,action:hyattNativeSearchAction,destination,tabId:options.existingTabId};
 if(process.env.HOTEL_DEV_OBSERVATION!=='1')throw new HotelError('INVALID_SEARCH','development-only');
 if(!validHyattNativeSearchRequest(request)||selection.source!=='hilton')throw new HotelError('INVALID_SEARCH','hyatt-native-search-input');validate(selection.source,selection.profile);
 const sessions=options.sessions??new Sessions(),controller=new AbortController(),signal=options.signal??controller.signal,interrupt=()=>controller.abort();
 if(!options.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 try{
  if(!hasHotelConnection('hilton',selection.profile,sessions))throw new HotelError('HOTEL_BROWSER_SETUP_REQUIRED');
  return await sessions.locked('hilton',selection.profile,async directory=>{
   const connection=readHotelDevelopmentConnection(directory,'hilton',selection.profile);let host:Awaited<ReturnType<typeof createHotelHost>>|undefined;
   try{host=await (options.hostFactory??createHotelHost)(connection);await host.wait(signal);if(!host.hyattNativeSearch)throw new HotelHostError('update-required');const result=await host.hyattNativeSearch(request,signal);if(!hyattNativeSearchMatches(result,request))throw new HotelError('UNEXPECTED_RESPONSE');return result;}
   finally{await host?.close();}
  });
 }catch(error){throw hotelBrowserError(error);}
 finally{if(!options.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}
