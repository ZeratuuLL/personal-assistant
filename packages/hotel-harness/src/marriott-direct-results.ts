import {createHotelHost,HotelHostError,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import {validMarriottPublicPriceRequest,marriottPublicPricesMatch,type MarriottPublicPriceResult} from '../../browser-extension/src/hotel/marriott-public-price-protocol.js';
import {readHotelDevelopmentConnection,hasHotelConnection,hotelBrowserError} from './browser-connection.js';
import {Sessions,validate} from './session.js';
import {HotelError} from './errors.js';

export async function investigateMarriottDirectResults(source:string,profile:string,query:{destination:string;checkIn:string;checkOut:string;adults:number},connectionSelection:{source:string;profile:string},options:{sessions?:Sessions;signal?:AbortSignal;hostFactory?:typeof createHotelHost;scanLimit?:number}={}):Promise<MarriottPublicPriceResult>{
 if(process.env.HOTEL_DEV_OBSERVATION!=='1')throw new HotelError('MARRIOTT_DIRECT_RESULTS_DEVELOPMENT_ONLY');
 const request={source,profile,action:'search-public-prices-direct-v1',query,scanLimit:options.scanLimit??40};
 if(!validMarriottPublicPriceRequest(request)||connectionSelection.source!=='hilton')throw new HotelError('INVALID_MARRIOTT_DIRECT_RESULTS_INPUT');
 request.query=structuredClone(request.query);
 validate(connectionSelection.source,connectionSelection.profile);
 const sessions=options.sessions??new Sessions(),controller=new AbortController(),interrupt=()=>controller.abort(),signal=options.signal??controller.signal;
 if(!options.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 try{
  if(!hasHotelConnection('hilton',connectionSelection.profile,sessions))throw new HotelError('HOTEL_BROWSER_SETUP_REQUIRED');
  return await sessions.locked('hilton',connectionSelection.profile,async directory=>{
   if(signal.aborted)throw new HotelError('HOTEL_SEARCH_CANCELLED');
   const connection=readHotelDevelopmentConnection(directory,'hilton',connectionSelection.profile);let host:HotelHost|undefined;
   try{host=await (options.hostFactory??createHotelHost)(connection);await host.wait(signal);const result=await host.marriottPublicPrices(request,signal);if(!marriottPublicPricesMatch(result,request))throw new HotelError('UNEXPECTED_RESPONSE');return result;}
   finally{await host?.close();}
  });
 }catch(error){if(error instanceof HotelHostError&&(error.reason==='timeout'||error.reason==='cancelled'))throw new HotelError(error.reason==='timeout'?'HOTEL_SEARCH_TIMEOUT':'HOTEL_SEARCH_CANCELLED');throw hotelBrowserError(error);}
 finally{if(!options.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}
