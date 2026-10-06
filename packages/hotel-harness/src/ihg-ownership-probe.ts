import {createHotelHost} from '../../browser-extension/src/hotel/host.js';
import {validIhgOwnershipResult,type IhgOwnershipRequest,type IhgOwnershipResult,type IhgOwnershipTarget} from '../../browser-extension/src/hotel/ihg-ownership-protocol.js';
import {hotelBrowserError} from './browser-connection.js';
import {readIhgOrdinaryRoute,readBoundIhgOrdinaryConnection} from './ihg-browser-account.js';
import {Sessions,validate} from './session.js';
import {HotelError} from './errors.js';

// Developer-only, credential-free inspection of the extension's durable IHG
// ownership record, classified as saved-credential recovery would see it. It
// holds the Hilton transport and IHG target locks (account order), uses only the
// existing binding's proof to scope the context match, never reads Keychain, and
// never writes or clears a binding, suppression marker or extension state.
// With target `recovery-preflight` it runs recovery's credential-free opening path
// instead (no Keychain, no login navigation or click, no marker), returning only
// a fixed outcome.
export async function probeIhgOwnership(profile:string,options:{sessions?:Sessions;hostFactory?:typeof createHotelHost;signal?:AbortSignal;target?:IhgOwnershipTarget}={}):Promise<IhgOwnershipResult>{
 validate('ihg',profile);
 if(options.target!==undefined&&options.target!=='ownership'&&options.target!=='recovery-preflight')throw new HotelError('INVALID_INPUT');
 if(process.env.HOTEL_DEV_OBSERVATION!=='1')throw new HotelError('DEVELOPER_OBSERVATION_DISABLED');
 const sessions=options.sessions??new Sessions(),controller=new AbortController(),signal=options.signal??controller.signal;
 try{
  const route=readIhgOrdinaryRoute(profile,sessions);
  return await sessions.locked('hilton',route.transport.profile,async()=>sessions.locked('ihg',profile,async()=>{
   if(JSON.stringify(readIhgOrdinaryRoute(profile,sessions))!==JSON.stringify(route))throw new HotelError('PROFILE_MISMATCH');
   const {connection,binding}=readBoundIhgOrdinaryConnection(profile,sessions);
   const host=await (options.hostFactory??createHotelHost)(connection,{expectedInstallationId:binding.installationId});
   try{
    await host.wait(signal);
    if(!host.inspectIhgOwnership)throw new HotelError('HOTEL_BROWSER_UPDATE_REQUIRED');
    // The ownership request bytes are unchanged; only the preflight target is sent.
    const request:IhgOwnershipRequest={source:'ihg',profile,action:'inspect-ownership',expected:{salt:binding.salt,identityDigest:binding.identityDigest},...(options.target==='recovery-preflight'?{target:'recovery-preflight' as const}:{})};
    const result=await host.inspectIhgOwnership(request,signal);
    if(!validIhgOwnershipResult(result,request))throw new HotelError('UNEXPECTED_RESPONSE');
    return result;
   }finally{await host.close();}
  }));
 }catch(error){throw hotelBrowserError(error);}
}
