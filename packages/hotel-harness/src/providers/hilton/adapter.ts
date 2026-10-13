import { defaultHiltonMaxDistanceKm,type HiltonPriceRequest,type HiltonPriceResult } from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';
import { HotelError } from '../../errors.js';
import { validateCriteria,validateQuery } from '../../request.js';
import { distanceScanPolicies } from '../../sources.js';
import type { HotelQuery,HotelResult,SearchCriteria } from '../../types.js';
import { commandSignal,runWork,type ConnectorSeams } from '../connector-run.js';
import type { HotelProviderAdapter } from '../provider.js';
import { hiltonAccount,hiltonMethods } from './account.js';
import { HiltonAccountDriver } from './connector-account.js';
import { hiltonCacheKey,readHiltonCache } from './connector-cache.js';
import { authenticatedHiltonResult,searchHiltonConnector } from './connector-search.js';
import { validateHiltonEvidence } from './normalize.js';
import { assertHiltonQuerySupported } from './search.js';

export async function searchHilton(query:HotelQuery,criteria:SearchCriteria&{refresh?:boolean;signal?:AbortSignal;onHumanLogin?:(message:string)=>void;connector?:ConnectorSeams}={}):Promise<HotelResult>{
 validateQuery(query);validateCriteria(criteria);
 query=structuredClone(query);
 criteria={...criteria,budgets:criteria.budgets?structuredClone(criteria.budgets):undefined};
 assertHiltonQuerySupported(query);
 if(criteria.maxDistanceKm!==undefined&&criteria.maxDistanceKm>distanceScanPolicies.hilton.maxDistanceKm)throw new HotelError('INVALID_SEARCH','max-distance');
 const {signal,dispose}=commandSignal(criteria.signal);
 try{
  return await runWork<HotelResult>({source:'hilton',profile:query.profile,action:'search',methods:hiltonMethods,driver:new HiltonAccountDriver(),signal,onHumanLogin:criteria.onHumanLogin,seams:criteria.connector,
   // The 15-minute raw-result cache is a separate path for unsuppressed bound profiles: a hit is a
   // historical capture, never a fresh account observation.
   early:criteria.refresh?undefined:(snapshot,directory)=>{
    const binding=snapshot.binding as {salt:string;identityDigest:string};
    const {source:_source,profile,...q}=query;
    const request:HiltonPriceRequest={source:'hilton',profile,action:'search-prices-v2',expected:{salt:binding.salt,identityDigest:binding.identityDigest},query:q,maxDistanceKm:criteria.maxDistanceKm??defaultHiltonMaxDistanceKm,name:criteria.name??null,brand:criteria.brand??null};
    const cached:HiltonPriceResult|undefined=readHiltonCache(directory,hiltonCacheKey(binding,request),request);
    return cached?authenticatedHiltonResult(query,cached,criteria,true):undefined;
   }},
   (operation,parts)=>searchHiltonConnector(operation,query,criteria,{cacheDirectory:parts.directory,refresh:criteria.refresh}));
 }finally{dispose();}
}
export const hiltonProviderAdapter:HotelProviderAdapter={
 assertQuerySupported:assertHiltonQuerySupported,
 search:(query,criteria,context)=>searchHilton(query,{...criteria,signal:context.signal,refresh:context.refresh,onHumanLogin:context.onHumanLogin,connector:context.connector}),
 validateEvidence: validateHiltonEvidence,
 account:hiltonAccount,
};
