import {createHotelHost,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import {observationAction,validObservationStay,observationMatchesRequest,type HiltonObservationRequest,type HiltonObservationStay,type HiltonObservationResult} from '../../browser-extension/src/hotel/observation-protocol.js';
import {readBoundHotelConnection,hasHotelConnection,hotelBrowserError} from './browser-connection.js';
import {Sessions,validate} from './session.js';
import {HotelError} from './errors.js';

export class HiltonObservationInputError extends Error {
 constructor(readonly code:'DEVELOPMENT_ONLY'|'INVALID_OBSERVATION_INPUT'){
  super(code==='DEVELOPMENT_ONLY'?'Set HOTEL_DEV_OBSERVATION=1 only for the fixed developer evidence operation.':'Use source hilton, an explicit profile, destination and future exact check-in/out dates. This observer is fixed to one room, one adult and no children.');
 }
}
export async function observeHiltonSearch(source:string,profile:string,stay:HiltonObservationStay,options:{sessions?:Sessions;signal?:AbortSignal;hostFactory?:typeof createHotelHost}={}):Promise<HiltonObservationResult>{
 if(process.env.HOTEL_DEV_OBSERVATION!=='1')throw new HiltonObservationInputError('DEVELOPMENT_ONLY');
 validate(source,profile);
 if(source!=='hilton'||!validObservationStay(stay)||stay.checkIn<new Date().toISOString().slice(0,10))throw new HiltonObservationInputError('INVALID_OBSERVATION_INPUT');
 const sessions=options.sessions??new Sessions(),controller=new AbortController(),interrupt=()=>controller.abort();
 if(!options.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 const signal=options.signal??controller.signal;
 try{return await sessions.locked(source,profile,async directory=>{
  if(!hasHotelConnection(source,profile,sessions))throw new HotelError('HOTEL_BROWSER_SETUP_REQUIRED');
  const {connection,binding}=readBoundHotelConnection(directory,source,profile);
  const request:HiltonObservationRequest={source:'hilton',profile,action:observationAction,expected:{salt:binding.salt,identityDigest:binding.identityDigest},stay};
  let host:HotelHost|undefined;
  try{
   host=await (options.hostFactory??createHotelHost)(connection);await host.wait(signal);
   const result=await host.observe(request,signal);
   if(!observationMatchesRequest(result,request))throw new HotelError('UNEXPECTED_RESPONSE');
   return result;
  }finally{await host?.close();}
 });}catch(error){throw hotelBrowserError(error);}
 finally{if(!options.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}
