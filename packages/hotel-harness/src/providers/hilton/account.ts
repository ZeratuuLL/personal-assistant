import type { Method } from '../../../../browser-extension/src/hotel/connector/contract.js';
import { hotelConnectorSetup } from '../../browser-connection.js';
import { HotelError } from '../../errors.js';
import { assertHotelBrowserSource } from '../../browser-connection.js';
import { validate } from '../../session.js';
import { commandSignal,verifyAccount,withSessions } from '../connector-run.js';
import type { AccountOptions,ConnectionOptions } from '../provider.js';
import { labelHiltonAccountError } from './account-errors.js';
import { hiltonAccountMethods,HiltonAccountDriver } from './connector-account.js';
import { hiltonSearchMethods } from './connector-search.js';

/** Engine method lists plus the human and consent steps the recovery policy may use. */
export const hiltonMethods = [...new Set([...hiltonAccountMethods,...hiltonSearchMethods,'human.wait','consent.request'])] as readonly Method[];

/** The binding confirmation runs between the proofs: the trace names it. */
const traceConsent=(driver:HiltonAccountDriver|undefined)=>{try{driver?.trace.enter('consent');driver?.trace.call('consent.request');}catch{/* diagnostics only */}};

export const hiltonAccount = {
 async setupConnection(profile:string,options:ConnectionOptions):Promise<string>{
  if(options.transportSource!==undefined||options.transportProfile!==undefined)throw new HotelError('INVALID_INPUT');
  return (await hotelConnectorSetup('hilton',profile,options)).text;
 },
 async connect(profile:string,action:'setup'|'attach'|'check'|'manual',options:AccountOptions):Promise<string>{
  validate('hilton',profile);assertHotelBrowserSource('hilton');
  const {signal,dispose}=commandSignal(options.signal);
  // One fresh driver per operation; a failure is labelled from the latest driver's trace.
  let driver:HiltonAccountDriver|undefined;
  try{await verifyAccount({source:'hilton',profile,action:action==='setup'?'attach':action,methods:hiltonMethods,driver:()=>driver=new HiltonAccountDriver(),signal,onHumanLogin:options.onHumanLogin,onBinding:()=>{traceConsent(driver);options.onProgress?.('account-confirmation');},seams:withSessions(options.connector,options.sessions)});}
  catch(error){throw labelHiltonAccountError(error,driver?.trace);}
  finally{dispose();}
  return `Hilton profile ${profile}: account verified; owned tabs closed.`;
 },
};
