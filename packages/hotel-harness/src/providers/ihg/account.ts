import type { Method } from '../../../../browser-extension/src/hotel/connector/contract.js';
import { hotelBrowserError,readHotelConnection } from '../../browser-connection.js';
import { HotelError } from '../../errors.js';
import { Sessions,validate } from '../../session.js';
import { commandSignal,verifyAccount,withSessions } from '../connector-run.js';
import type { AccountOptions,ConnectionOptions } from '../provider.js';
import { ihgAccountMethods,IhgAccountDriver } from './connector-account.js';
import { IhgAnchorStore } from './connector-anchor.js';
import { ihgSearchMethods } from './connector-search.js';
import { fingerprint,readBinding,writeIhgRoute,type Route } from './state.js';

/** Engine method lists plus the 4 MiB offers capability the IHG price reads need. */
export const ihgMethods = [...new Set([...ihgAccountMethods,...ihgSearchMethods])] as readonly Method[];
export const ihgCapabilities = ['hotels.ihg-offers-4m.v1'] as const;

export async function setupIhgOrdinaryRoute(profile:string,transportSource:string|undefined,transportProfile:string|undefined,sessions=new Sessions()):Promise<string>{
 validate('ihg',profile);validate(transportSource,transportProfile);
 if(transportSource!=='hilton')throw new HotelError('HOTEL_BROWSER_UNSUPPORTED');
 try{return await sessions.locked('hilton',transportProfile,async transportDirectory=>{
  const connection=readHotelConnection(transportDirectory,'hilton',transportProfile);
  return sessions.locked('ihg',profile,async directory=>{
   const connectionDigest=fingerprint(connection),binding=readBinding(directory,profile);
   if(binding&&binding.connectionDigest!==connectionDigest)throw new HotelError('PROFILE_MISMATCH');
   const route:Route={version:1,source:'ihg',profile,transport:{source:'hilton',profile:transportProfile},connectionDigest};
   writeIhgRoute(directory,route);
   return `IHG ${profile} uses the Hotels extension already installed for ${transportSource}/${transportProfile}. Allow www.ihg.com in the extension, then run hotel auth attach --source ihg --profile ${profile}. The account is verified live before attachment; no browser profile is copied.`;
  });
 });}catch(error){throw hotelBrowserError(error);}
}

export const ihgAccount = {
 async setupConnection(profile:string,options:ConnectionOptions):Promise<string>{
  if(options.browserDirectory!==undefined)throw new HotelError('INVALID_INPUT');
  return setupIhgOrdinaryRoute(profile,options.transportSource,options.transportProfile,options.sessions);
 },
 async connect(profile:string,action:'setup'|'attach'|'check'|'manual',options:AccountOptions):Promise<string>{
  validate('ihg',profile);
  const {signal,dispose}=commandSignal(options.signal);
  try{await verifyAccount({source:'ihg',profile,action:action==='setup'?'attach':action,methods:ihgMethods,capabilities:ihgCapabilities,driver:directory=>new IhgAccountDriver({anchors:new IhgAnchorStore(directory)}),signal,onHumanLogin:options.onHumanLogin,onBinding:()=>options.onProgress?.('account-confirmation'),seams:withSessions(options.connector,options.sessions)});}
  finally{dispose();}
  return `IHG profile ${profile}: account verified; transient tabs closed; one inactive session anchor retained.`;
 },
};
