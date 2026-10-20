import type { Method } from '../../../../browser-extension/src/hotel/connector/contract.js';
import { validate } from '../../session.js';
import { commandSignal,verifyAccount,withSessions } from '../connector-run.js';
import type { AccountOptions } from '../provider.js';
import { ihgAccountMethods,IhgAccountDriver } from './connector-account.js';
import { IhgAnchorStore } from './connector-anchor.js';
import { ihgSearchMethods } from './connector-search.js';

/** Engine method lists plus the 4 MiB offers capability the IHG price reads need. */
export const ihgMethods = [...new Set([...ihgAccountMethods,...ihgSearchMethods])] as readonly Method[];
export const ihgCapabilities = ['hotels.ihg-offers-4m.v1'] as const;

export const ihgAccount = {
 async connect(profile:string,action:'check'|'login',options:AccountOptions):Promise<string>{
  validate('ihg',profile);
  const {signal,dispose}=commandSignal(options.signal);
  try{await verifyAccount({source:'ihg',profile,action,methods:ihgMethods,capabilities:ihgCapabilities,driver:directory=>new IhgAccountDriver({anchors:new IhgAnchorStore(directory)}),signal,onHumanLogin:options.onHumanLogin,seams:withSessions(options.connector,options.sessions)});}
  finally{dispose();}
  return `IHG profile ${profile}: session verified; transient tabs closed; one inactive session anchor retained.`;
 },
};
