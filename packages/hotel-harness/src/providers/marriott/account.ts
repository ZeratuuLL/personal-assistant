import type { Method } from '../../../../browser-extension/src/hotel/connector/contract.js';
import { HotelError } from '../../errors.js';
import { validate } from '../../session.js';
import { commandSignal,verifyAccount,withSessions } from '../connector-run.js';
import type { AccountOptions,ConnectionOptions } from '../provider.js';
import { MarriottAccountDriver } from './connector-account.js';
import { labelMarriottAccountError } from './errors.js';
import { marriottAccountMethods,marriottSearchMethods } from './connector-browser.js';
import { setupMarriottPublicRoute } from './state.js';

/** Engine method lists: public search plus the account proof, human sign-in and consent. */
export const marriottMethods = [...new Set([...marriottSearchMethods,...marriottAccountMethods])] as readonly Method[];

export const marriottAccount = {
 async setupConnection(profile:string,options:ConnectionOptions):Promise<string>{
  if(options.browserDirectory!==undefined)throw new HotelError('INVALID_INPUT');
  return setupMarriottPublicRoute(profile,options.transportSource,options.transportProfile,options.sessions);
 },
 async connect(profile:string,action:'setup'|'attach'|'check'|'manual',options:AccountOptions):Promise<string>{
  validate('marriott',profile);
  const {signal,dispose}=commandSignal(options.signal);
  const driver=new MarriottAccountDriver(options.connector?.marriottTiming);
  try{await verifyAccount({source:'marriott',profile,action:action==='setup'?'attach':action,methods:marriottMethods,driver:()=>driver,signal,onHumanLogin:options.onHumanLogin,onBinding:()=>{driver.trace.enter('consent');driver.trace.call('consent.request');options.onProgress?.('account-confirmation');},seams:withSessions(options.connector,options.sessions)});}
  catch(error){throw labelMarriottAccountError(error,driver.trace);}
  finally{dispose();}
  return `Marriott profile ${profile}: account verified; owned tabs closed.`;
 },
};
