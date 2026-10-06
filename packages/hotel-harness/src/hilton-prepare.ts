import {createHotelHost} from '../../browser-extension/src/hotel/host.js';
import {validHiltonPrepareResult,type HiltonPrepareRequest,type HiltonPrepareResult} from '../../browser-extension/src/hotel/hilton-prepare-protocol.js';
import {hotelBrowserError,readBoundHotelConnection} from './browser-connection.js';
import {Sessions,validate} from './session.js';
import {HotelError} from './errors.js';

// Developer-only (HOTEL_DEV_OBSERVATION=1) preparation for a Hilton saved-
// credential recovery test. Under the Hilton profile lock it asks the bound
// extension connection to prove the bound account in a fresh owned tab and either
// classify (`inspect`) or click once (`sign-out`) the site's own visible sign-out
// control. It never reads Keychain, never writes or clears a binding, marker or
// session, and never runs recovery itself; the next ordinary search does that.
export async function prepareHiltonRecovery(profile:string,mode:'inspect'|'sign-out',options:{sessions?:Sessions;hostFactory?:typeof createHotelHost;signal?:AbortSignal}={}):Promise<HiltonPrepareResult>{
 validate('hilton',profile);
 if(mode!=='inspect'&&mode!=='sign-out')throw new HotelError('INVALID_INPUT');
 if(process.env.HOTEL_DEV_OBSERVATION!=='1')throw new HotelError('DEVELOPER_OBSERVATION_DISABLED');
 const sessions=options.sessions??new Sessions(),controller=new AbortController(),signal=options.signal??controller.signal;
 try{
  return await sessions.locked('hilton',profile,async directory=>{
   const bound=readBoundHotelConnection(directory,'hilton',profile),{connection,binding}=bound;
   const host=await (options.hostFactory??createHotelHost)(connection);
   let result:HiltonPrepareResult;
   try{
    await host.wait(signal);
    if(!host.prepareHiltonSignOut)throw new HotelError('HOTEL_BROWSER_UPDATE_REQUIRED');
    const request:HiltonPrepareRequest={source:'hilton',profile,action:'hilton-prepare-recovery-v1',expected:{salt:binding.salt,identityDigest:binding.identityDigest},mode};
    result=await host.prepareHiltonSignOut(request,signal);
    if(!validHiltonPrepareResult(result,request))throw new HotelError('UNEXPECTED_RESPONSE');
   }finally{await host.close();}
   if(JSON.stringify(readBoundHotelConnection(directory,'hilton',profile))!==JSON.stringify(bound))throw new HotelError('PROFILE_MISMATCH');
   return result;
  });
 }catch(error){throw hotelBrowserError(error);}
}
