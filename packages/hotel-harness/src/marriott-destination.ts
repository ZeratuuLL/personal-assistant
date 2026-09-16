import {createHotelHost,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import {marriottDestinationAction,validMarriottDestinationRequest,marriottDestinationMatchesRequest,type MarriottDestinationResult} from '../../browser-extension/src/hotel/marriott-destination-protocol.js';
import {readHotelDevelopmentConnection,hasHotelConnection,hotelBrowserError} from './browser-connection.js';
import {Sessions,validate} from './session.js';
import {HotelError} from './errors.js';

export async function observeMarriottDestination(source:string,profile:string,destination:string,connectionSelection:{source:string;profile:string},options:{sessions?:Sessions;signal?:AbortSignal;hostFactory?:typeof createHotelHost}={}):Promise<MarriottDestinationResult>{
 if(process.env.HOTEL_DEV_OBSERVATION!=='1')throw new HotelError('MARRIOTT_DESTINATION_DEVELOPMENT_ONLY');
 const request={source,profile,action:marriottDestinationAction,destination};
 if(!validMarriottDestinationRequest(request)||connectionSelection.source!=='hilton')throw new HotelError('INVALID_MARRIOTT_DESTINATION_INPUT');
 validate(connectionSelection.source,connectionSelection.profile);
 const sessions=options.sessions??new Sessions(),controller=new AbortController(),interrupt=()=>controller.abort();
 const signal=options.signal??controller.signal;
 if(!options.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 try{
  if(!hasHotelConnection('hilton',connectionSelection.profile,sessions))throw new HotelError('HOTEL_BROWSER_SETUP_REQUIRED');
  return await sessions.locked('hilton',connectionSelection.profile,async directory=>{
   const connection=readHotelDevelopmentConnection(directory,'hilton',connectionSelection.profile);
   let host:HotelHost|undefined;
   try{host=await (options.hostFactory??createHotelHost)(connection);await host.wait(signal);const result=await host.marriottDestination(request,signal);if(!marriottDestinationMatchesRequest(result,request))throw new HotelError('UNEXPECTED_RESPONSE');return result;}
   finally{await host?.close();}
  });
 }catch(error){throw hotelBrowserError(error);}
 finally{if(!options.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}
