import type { Method } from '../../../../browser-extension/src/hotel/connector/contract.js';
import { validate } from '../../session.js';
import { commandSignal,verifyAccount,withSessions } from '../connector-run.js';
import type { AccountOptions } from '../provider.js';
import { ihgAccountMethods,IhgAccountDriver } from './connector-account.js';
import { IhgAnchorStore } from './connector-anchor.js';

/** The account methods plus what the layered reads use: the home page's destination lookup and the page reads and clicks. */
export const ihgMethods = [...new Set<Method>([...ihgAccountMethods,'fetch.read','dom.read','dom.click','dom.scroll'])] as readonly Method[];

export const ihgAccount = {
 async connect(profile:string,action:'check'|'login',options:AccountOptions):Promise<string>{
  validate('ihg',profile);
  const {signal,dispose}=commandSignal(options.signal);
  try{await verifyAccount({source:'ihg',profile,action,methods:ihgMethods,driver:directory=>new IhgAccountDriver({anchors:new IhgAnchorStore(directory)}),signal,onHumanLogin:options.onHumanLogin,seams:withSessions(options.connector,options.sessions)});}
  finally{dispose();}
  return `IHG profile ${profile}: session verified; transient tabs closed; one inactive session anchor retained.`;
 },
};
