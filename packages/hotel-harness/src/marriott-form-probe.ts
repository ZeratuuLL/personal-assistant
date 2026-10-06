import {randomBytes} from 'node:crypto';
import {createHotelHost} from '../../browser-extension/src/hotel/host.js';
import {recoveryResultMatchesRequest,type MarriottFormProbeRequest,type MarriottFormProbeResult} from '../../browser-extension/src/hotel/recovery-protocol.js';
import {hotelBrowserError} from './browser-connection.js';
import {withMarriottAccountLocks} from './marriott-account-locks.js';
import {Sessions,validate} from './session.js';
import {HotelError} from './errors.js';

// Developer-only, credential-free investigation of Marriott's sign-in form under
// the same Marriott target and transport locks as account work. It never reads
// Keychain, never fills or submits, and never writes or clears a binding or
// suppression marker. The result is the extension's finite, value-free shape.
// The salt only scopes result matching; it is random and never stored.
export async function probeMarriottLoginForm(profile:string,options:{sessions?:Sessions;hostFactory?:typeof createHotelHost;signal?:AbortSignal}={}):Promise<MarriottFormProbeResult>{
 validate('marriott',profile);
 if(process.env.HOTEL_DEV_OBSERVATION!=='1')throw new HotelError('DEVELOPER_OBSERVATION_DISABLED');
 const sessions=options.sessions??new Sessions(),controller=new AbortController(),signal=options.signal??controller.signal;
 try{
  return await withMarriottAccountLocks(profile,async context=>{
   const host=await (options.hostFactory??createHotelHost)(context.connection);
   try{
    await host.wait(signal);
    if(!host.probeMarriottForm)throw new HotelError('HOTEL_BROWSER_UPDATE_REQUIRED');
    const request:MarriottFormProbeRequest={source:'marriott',profile,salt:randomBytes(32).toString('hex'),action:'probe-form',automaticTimeoutMs:60000};
    const result=await host.probeMarriottForm(request,signal);
    if(!recoveryResultMatchesRequest(result,{source:'marriott',profile,salt:request.salt,probe:true}))throw new HotelError('UNEXPECTED_RESPONSE');
    return result as MarriottFormProbeResult;
   }finally{await host.close();}
  },sessions);
 }catch(error){throw hotelBrowserError(error);}
}
