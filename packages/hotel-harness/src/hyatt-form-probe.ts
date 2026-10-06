import {createHotelHost} from '../../browser-extension/src/hotel/host.js';
import {hyattFormProbeResultMatches,type HyattFormProbeRequest,type HyattFormProbeResult,type HyattFormProbeTarget} from '../../browser-extension/src/hotel/hyatt-bootstrap-protocol.js';
import {hotelBrowserError} from './browser-connection.js';
import {withHyattAccountLocks} from './hyatt-account-locks.js';
import {Sessions,validate} from './session.js';
import {HotelError} from './errors.js';

// Developer-only, credential-free investigation of Hyatt's traditional login
// form under the same Hyatt target and transport locks as account work. It never
// reads Keychain, never fills or submits, and never writes or clears a binding
// or suppression marker. The result is the extension's finite, value-free shape,
// or with target `account-structure` the loyalty page's finite sign-in structure,
// or with `account-overview-structure` that structure plus finite identity-label
// evidence on the fixed account-overview route, or with `login-route` the shape and
// resource summary of the fixed traditional-login route opened directly. A ready
// login route proves availability only and never authorizes a login.
export async function probeHyattLoginForm(profile:string,options:{sessions?:Sessions;hostFactory?:typeof createHotelHost;signal?:AbortSignal;target?:HyattFormProbeTarget}={}):Promise<HyattFormProbeResult>{
 validate('hyatt',profile);
 if(options.target!==undefined&&options.target!=='login-form'&&options.target!=='account-structure'&&options.target!=='account-overview-structure'&&options.target!=='login-route')throw new HotelError('INVALID_INPUT');
 if(process.env.HOTEL_DEV_OBSERVATION!=='1')throw new HotelError('DEVELOPER_OBSERVATION_DISABLED');
 const sessions=options.sessions??new Sessions(),controller=new AbortController(),signal=options.signal??controller.signal;
 try{
  return await withHyattAccountLocks(profile,async context=>{
   const host=await (options.hostFactory??createHotelHost)(context.connection);
   try{
    await host.wait(signal);
    if(!host.probeHyattForm)throw new HotelError('HOTEL_BROWSER_UPDATE_REQUIRED');
    // The legacy request bytes are unchanged; only the new target is sent.
    const request:HyattFormProbeRequest={source:'hyatt',profile,action:'probe-form',automaticTimeoutMs:60000,...(options.target==='account-structure'||options.target==='account-overview-structure'||options.target==='login-route'?{target:options.target}:{})};
    const result=await host.probeHyattForm(request,signal);
    if(!hyattFormProbeResultMatches(result,request))throw new HotelError('UNEXPECTED_RESPONSE');
    return result;
   }finally{await host.close();}
  },sessions);
 }catch(error){throw hotelBrowserError(error);}
}
