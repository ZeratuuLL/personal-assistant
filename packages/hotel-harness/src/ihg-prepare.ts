import {createHotelHost} from '../../browser-extension/src/hotel/host.js';
import {validIhgPrepareResult,type IhgPrepareRequest,type IhgPrepareResult} from '../../browser-extension/src/hotel/ihg-prepare-protocol.js';
import {hotelBrowserError} from './browser-connection.js';
import {readIhgOrdinaryRoute,readBoundIhgOrdinaryConnection} from './ihg-browser-account.js';
import {Sessions,validate} from './session.js';
import {HotelError} from './errors.js';

// Developer-only (HOTEL_DEV_OBSERVATION=1) preparation for a saved-credential
// recovery test. Under the Hilton transport and IHG target locks it proves the
// bound installation, then asks the extension to verify the bound account in a
// fresh owned tab and either classify (`inspect`) or click once (`sign-out`) the
// site's own visible sign-out control. It never reads Keychain, never writes or
// clears a binding, marker or anchor, and never runs recovery itself.
// `structure` (developer `--structure`, inspect only) adds the bounded header
// structure to the inspected result. Since v5 that diagnostic does not require a
// proved site session: it stops only on a different available SDK identity and
// reports the account reader's last stage (no account claim). It takes no
// selector, URL or script.
export async function prepareIhgRecovery(profile:string,mode:'inspect'|'sign-out',options:{sessions?:Sessions;hostFactory?:typeof createHotelHost;signal?:AbortSignal;structure?:boolean}={}):Promise<IhgPrepareResult>{
 validate('ihg',profile);
 if(mode!=='inspect'&&mode!=='sign-out'||options.structure&&mode!=='inspect')throw new HotelError('INVALID_INPUT');
 if(process.env.HOTEL_DEV_OBSERVATION!=='1')throw new HotelError('DEVELOPER_OBSERVATION_DISABLED');
 const sessions=options.sessions??new Sessions(),controller=new AbortController(),signal=options.signal??controller.signal;
 try{
  const route=readIhgOrdinaryRoute(profile,sessions);
  return await sessions.locked('hilton',route.transport.profile,async()=>sessions.locked('ihg',profile,async()=>{
   if(JSON.stringify(readIhgOrdinaryRoute(profile,sessions))!==JSON.stringify(route))throw new HotelError('PROFILE_MISMATCH');
   const bound=readBoundIhgOrdinaryConnection(profile,sessions),{connection,binding}=bound;
   const host=await (options.hostFactory??createHotelHost)(connection,{expectedInstallationId:binding.installationId});
   let result:IhgPrepareResult;
   try{
    await host.wait(signal);
    if(!host.prepareIhgRecovery||!host.installation)throw new HotelError('HOTEL_BROWSER_UPDATE_REQUIRED');
    const request:IhgPrepareRequest={source:'ihg',profile,action:'prepare-recovery-v1',expected:{salt:binding.salt,identityDigest:binding.identityDigest},mode,...(options.structure?{structure:true as const}:{})};
    result=await host.prepareIhgRecovery(request,signal);
    if(!validIhgPrepareResult(result,request))throw new HotelError('UNEXPECTED_RESPONSE');
    if(await host.installation(signal,binding.installationId)!==binding.installationId)throw new HotelError('PROFILE_MISMATCH');
   }finally{await host.close();}
   if(JSON.stringify(readBoundIhgOrdinaryConnection(profile,sessions))!==JSON.stringify(bound)||JSON.stringify(readIhgOrdinaryRoute(profile,sessions))!==JSON.stringify(route))throw new HotelError('PROFILE_MISMATCH');
   return result;
  }));
 }catch(error){throw hotelBrowserError(error);}
}
