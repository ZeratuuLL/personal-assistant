import {readAccountConnection,readAccountBinding,accountHostOptions} from '../browser-transport.js';
import {profiles,type ProfileStore} from '../profile.js';
import {FlightError,IdentityRequiredError} from '../errors.js';
import {type Connection} from '../../../browser-extension/src/install.js';
import {createAccountHost} from '../../../credential-worker/src/extension-host.js';
import {validDeltaQuery,validDeltaCapture,deltaCaptureMatches,type DeltaOffersCapture,type DeltaSearchQuery} from '../../../browser-extension/src/delta-search-protocol.js';
import {mapExtensionTransport,requireVerifiedAccount} from './extension-session.js';
import {diagnosticStep} from '../diagnostics.js';
// Internal source operation, also used to obtain the first flight-only sample.
// Promotion to public search waits for real pricing and return-contract evidence.
export async function captureDeltaSearch(profile:string,query:DeltaSearchQuery,store:ProfileStore=profiles,dependencies:{connection?:()=>Connection;host?:typeof createAccountHost}={}):Promise<DeltaOffersCapture> {
 if(!validDeltaQuery(query))throw new FlightError('INVALID_INPUT');
 try{return await store.withLock('delta',profile,async directory=>{
  const connection=(dependencies.connection??(()=>readAccountConnection(directory)))();
  const binding=readAccountBinding(directory,'delta',profile,connection);
  if(!binding)throw new IdentityRequiredError();
  const controller=new AbortController(),cancel=()=>controller.abort();process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
  let host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
  try{
   host=await(dependencies.host??createAccountHost)(connection,accountHostOptions(connection,'headed',controller.signal));await host.wait(controller.signal);
   const result=await host.run({action:'delta-search',source:'delta',profile,expected:{salt:binding.salt,identityDigest:binding.identityDigest},query},controller.signal,180000);
   if(result.status==='account-required'){requireVerifiedAccount(result.account);throw new FlightError('UNEXPECTED_RESPONSE');}
   if(result.status==='search-error'){diagnosticStep(`delta-search-${result.reason}`);throw new FlightError(result.reason==='browser-required'?'BROWSER_CONNECTION_REQUIRED':result.reason==='cancelled'?'LOGIN_CANCELLED':'UNEXPECTED_RESPONSE');}
   if(!validDeltaCapture(result.data)||!deltaCaptureMatches(result.data,query))throw new FlightError('UNEXPECTED_RESPONSE');
   diagnosticStep('delta-search-captured');return result.data;
  }finally{await host?.close();process.off('SIGINT',cancel);process.off('SIGTERM',cancel);}
 });}catch(error){mapExtensionTransport(error);}
}
