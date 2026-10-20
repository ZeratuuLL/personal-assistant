import type { Method } from '../../../../browser-extension/src/hotel/connector/contract.js';
import { validate } from '../../session.js';
import { commandSignal,verifyAccount,withSessions } from '../connector-run.js';
import type { AccountOptions } from '../provider.js';
import { labelHiltonAccountError } from './account-errors.js';
import { hiltonAccountMethods,HiltonAccountDriver } from './connector-account.js';
import { hiltonSearchMethods } from './connector-search.js';

/** Engine method lists plus the human sign-in step explicit login may use. */
export const hiltonMethods = [...new Set([...hiltonAccountMethods,...hiltonSearchMethods,'human.wait'])] as readonly Method[];

export const hiltonAccount = {
 async connect(profile:string,action:'check'|'login',options:AccountOptions):Promise<string>{
  validate('hilton',profile);
  const {signal,dispose}=commandSignal(options.signal);
  // One fresh driver per operation; a failure is labelled from the latest driver's trace.
  let driver:HiltonAccountDriver|undefined;
  try{await verifyAccount({source:'hilton',profile,action,methods:hiltonMethods,driver:()=>driver=new HiltonAccountDriver(),signal,onHumanLogin:options.onHumanLogin,seams:withSessions(options.connector,options.sessions)});}
  catch(error){throw labelHiltonAccountError(error,driver?.trace);}
  finally{dispose();}
  return `Hilton profile ${profile}: session verified; owned tabs closed.`;
 },
};
