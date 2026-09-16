import {createHotelHost,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import {discoveryAction,validDiscoveryRequest,discoveryMatchesRequest,type HotelDiscoveryResult} from '../../browser-extension/src/hotel/discovery-protocol.js';
import {readHotelDevelopmentConnection,hasHotelConnection,hotelBrowserError} from './browser-connection.js';
import {Sessions,validate} from './session.js';
import {HotelError} from './errors.js';
export async function discoverHotelEntry(source:string,profile:string,connectionSelection:{source:string;profile:string},options:{activeTabCheck?:boolean;existingTabId?:number;sessions?:Sessions;signal?:AbortSignal;hostFactory?:typeof createHotelHost}={}):Promise<HotelDiscoveryResult>{
 if(process.env.HOTEL_DEV_OBSERVATION!=='1')throw new HotelError('INVALID_SEARCH','development-only');
 if(options.activeTabCheck===true&&options.existingTabId!==undefined)throw new HotelError('INVALID_SEARCH','hotel-entry-discovery-input');
 const request={source,profile,action:discoveryAction,step:options.existingTabId!==undefined?'existing-entry':options.activeTabCheck===true?'entry-activation-check':'entry',...(options.existingTabId!==undefined?{tabId:options.existingTabId}:{})};
 if(!validDiscoveryRequest(request)||connectionSelection.source!=='hilton')throw new HotelError('INVALID_SEARCH','hotel-entry-discovery-input');
 validate(connectionSelection.source,connectionSelection.profile);
 const sessions=options.sessions??new Sessions(),controller=new AbortController(),interrupt=()=>controller.abort();
 const signal=options.signal??controller.signal;
 if(!options.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 try{
  if(!hasHotelConnection('hilton',connectionSelection.profile,sessions))throw new HotelError('HOTEL_BROWSER_SETUP_REQUIRED');
  return await sessions.locked('hilton',connectionSelection.profile,async directory=>{
   const connection=readHotelDevelopmentConnection(directory,'hilton',connectionSelection.profile);
   let host:HotelHost|undefined;
   try{host=await (options.hostFactory??createHotelHost)(connection);await host.wait(signal);const result=await host.discover(request,signal);if(!discoveryMatchesRequest(result,request))throw new HotelError('UNEXPECTED_RESPONSE');return result;}
   finally{await host?.close();}
  });
 }catch(error){throw hotelBrowserError(error);}
 finally{if(!options.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}
