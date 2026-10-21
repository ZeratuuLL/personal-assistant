import type { HotelQuery,HotelResult,SearchCriteria } from '../../types.js';
import { commandSignal,runWork,type ConnectorSeams } from '../connector-run.js';
import type { HotelProviderAdapter } from '../provider.js';
import { ihgAccount,ihgCapabilities,ihgMethods } from './account.js';
import { IhgAccountDriver } from './connector-account.js';
import { IhgAnchorStore } from './connector-anchor.js';
import { searchIhgConnector } from './connector-search.js';
import { ihgLayers } from './layers.js';
import { ihgSessionEndedResult,validateIhgEvidence } from './normalize.js';

import { assertIhgQuerySupported,validateIhgOrdinarySearch } from './search.js';

export async function searchIhg(query:HotelQuery,criteria:SearchCriteria&{signal?:AbortSignal;onHumanLogin?:(message:string)=>void;connector?:ConnectorSeams;invocation?:import('../../connector/recovery.js').InvocationAuth}={}):Promise<HotelResult> {
 validateIhgOrdinarySearch(query,criteria);
 query=structuredClone(query);criteria={...criteria,budgets:criteria.budgets?structuredClone(criteria.budgets):undefined};
 const {signal:external,onHumanLogin,connector,invocation,...search}=criteria;
 const {signal,dispose}=commandSignal(external);
 try{
  return await runWork<HotelResult>({source:'ihg',profile:query.profile,action:'search',methods:ihgMethods,capabilities:ihgCapabilities,driver:directory=>new IhgAccountDriver({anchors:new IhgAnchorStore(directory)}),signal,onHumanLogin,seams:connector,invocation},
   // Rotation: the proved account tab carries the search across operations (connector-search.ts).
   (operation,parts)=>searchIhgConnector(operation,query,search,parts.reopen?{rotation:{driver:parts.driver as IhgAccountDriver,reopen:parts.reopen}}:{}),
   // A signed-out final proof after an authenticated scan keeps the hotels priced in that session.
   ihgSessionEndedResult);
 }finally{dispose();}
}

export const ihgProviderAdapter:HotelProviderAdapter={
 assertQuerySupported:assertIhgQuerySupported,
 search:(query,criteria,context)=>searchIhg(query,{...criteria,signal:context.signal,onHumanLogin:context.onHumanLogin,connector:context.connector,invocation:context.invocation}),
 validateEvidence: validateIhgEvidence,
 account:ihgAccount,
 layers:ihgLayers,
};
