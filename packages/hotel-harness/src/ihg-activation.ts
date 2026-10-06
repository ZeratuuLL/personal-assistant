import {createHotelHost} from '../../browser-extension/src/hotel/host.js';
import {validIhgActivationResult,type IhgActivationRequest,type IhgActivationResult} from '../../browser-extension/src/hotel/ihg-activation-protocol.js';
import {hotelBrowserError} from './browser-connection.js';
import {readIhgOrdinaryRoute,readBoundIhgOrdinaryConnection} from './ihg-browser-account.js';
import {Sessions,validate} from './session.js';
import {HotelError} from './errors.js';

// Developer-only (HOTEL_DEV_OBSERVATION=1) IHG site-session activation
// (`hotel dev prepare-recovery --sign-in`). Under the Hilton transport and IHG
// target locks it proves the bound installation, then asks the extension to verify
// the bound SDK account and click the site's own visible Sign In control once,
// observing only a persistent form, a challenge or a confirmed site session on a
// fresh home document. It never reads Keychain, fills, submits or signs out, and
// never writes or clears a binding, marker or anchor. It takes no selector, URL
// or script.
export async function activateIhgSignIn(profile:string,options:{sessions?:Sessions;hostFactory?:typeof createHotelHost;signal?:AbortSignal}={}):Promise<IhgActivationResult>{
 validate('ihg',profile);
 if(process.env.HOTEL_DEV_OBSERVATION!=='1')throw new HotelError('DEVELOPER_OBSERVATION_DISABLED');
 const sessions=options.sessions??new Sessions(),controller=new AbortController(),signal=options.signal??controller.signal;
 try{
  const route=readIhgOrdinaryRoute(profile,sessions);
  return await sessions.locked('hilton',route.transport.profile,async()=>sessions.locked('ihg',profile,async()=>{
   if(JSON.stringify(readIhgOrdinaryRoute(profile,sessions))!==JSON.stringify(route))throw new HotelError('PROFILE_MISMATCH');
   const bound=readBoundIhgOrdinaryConnection(profile,sessions),{connection,binding}=bound;
   const host=await (options.hostFactory??createHotelHost)(connection,{expectedInstallationId:binding.installationId});
   let result:IhgActivationResult;
   try{
    await host.wait(signal);
    if(!host.activateIhgSignIn||!host.installation)throw new HotelError('HOTEL_BROWSER_UPDATE_REQUIRED');
    const request:IhgActivationRequest={source:'ihg',profile,action:'activate-sign-in-v1',expected:{salt:binding.salt,identityDigest:binding.identityDigest}};
    result=await host.activateIhgSignIn(request,signal);
    if(!validIhgActivationResult(result,request))throw new HotelError('UNEXPECTED_RESPONSE');
    if(await host.installation(signal,binding.installationId)!==binding.installationId)throw new HotelError('PROFILE_MISMATCH');
   }finally{await host.close();}
   if(JSON.stringify(readBoundIhgOrdinaryConnection(profile,sessions))!==JSON.stringify(bound)||JSON.stringify(readIhgOrdinaryRoute(profile,sessions))!==JSON.stringify(route))throw new HotelError('PROFILE_MISMATCH');
   return result;
  }));
 }catch(error){throw hotelBrowserError(error);}
}
