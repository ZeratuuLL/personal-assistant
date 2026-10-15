import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultHiltonMaxDistanceKm,type HiltonPriceRequest,type HiltonPriceResult } from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';
import { HotelError } from '../../errors.js';
import { validateCriteria,validateQuery } from '../../request.js';
import { distanceScanPolicies } from '../../sources.js';
import type { HotelQuery,HotelResult,SearchCriteria } from '../../types.js';
import { commandSignal,runWork,type ConnectorSeams } from '../connector-run.js';
import type { HotelProviderAdapter } from '../provider.js';
import { labelHiltonAccountError } from './account-errors.js';
import { hiltonAccount,hiltonMethods } from './account.js';
import { HiltonAccountDriver } from './connector-account.js';
import { hiltonCacheKey,readHiltonCache,writeHiltonCache } from './connector-cache.js';
import { authenticatedHiltonResult,labelHiltonStop,searchHiltonConnector,type HiltonSearchDiagnostic } from './connector-search.js';
import { validateHiltonEvidence } from './normalize.js';
import { assertHiltonQuerySupported } from './search.js';

type Binding={salt:string;identityDigest:string};
function priceRequest(query:HotelQuery,criteria:SearchCriteria,binding:Binding):HiltonPriceRequest{
 const {source:_source,profile,...q}=query;
 return {source:'hilton',profile,action:'search-prices-v2',expected:{salt:binding.salt,identityDigest:binding.identityDigest},query:q,maxDistanceKm:criteria.maxDistanceKm??defaultHiltonMaxDistanceKm,name:criteria.name??null,brand:criteria.brand??null};
}
export async function searchHilton(query:HotelQuery,criteria:SearchCriteria&{refresh?:boolean;signal?:AbortSignal;onHumanLogin?:(message:string)=>void;connector?:ConnectorSeams}={}):Promise<HotelResult>{
 validateQuery(query);validateCriteria(criteria);
 query=structuredClone(query);
 criteria={...criteria,budgets:criteria.budgets?structuredClone(criteria.budgets):undefined};
 assertHiltonQuerySupported(query);
 if(criteria.maxDistanceKm!==undefined&&criteria.maxDistanceKm>distanceScanPolicies.hilton.maxDistanceKm)throw new HotelError('INVALID_SEARCH','max-distance');
 const {signal:external,onHumanLogin,connector,refresh,...search}=criteria;
 const {signal,dispose}=commandSignal(external);
 // The engine writes its raw capture into a private staging directory. It reaches the reusable cache only
 // after the whole attested operation (final proof and cleanup included) has succeeded.
 const staging=fs.mkdtempSync(path.join(os.tmpdir(),'hilton-stage-'));
 let published:(()=>void)|undefined;
 // One fresh driver per operation (the search operation, then any authentication operation);
 // an account failure is labelled from the latest driver's trace.
 let driver:HiltonAccountDriver|undefined;
 // B2-C: where the work stood if the operation stopped during it (a stop that wins the race keeps that rooms step).
 let work:HiltonSearchDiagnostic|undefined;
 try{
  const result=await runWork<HotelResult>({source:'hilton',profile:query.profile,action:'search',methods:hiltonMethods,driver:()=>driver=new HiltonAccountDriver(),signal,onHumanLogin,seams:connector,
   // The 15-minute raw-result cache is a separate path for unsuppressed bound profiles: a hit is a
   // historical capture, never a fresh account observation.
   early:refresh?undefined:(snapshot,directory)=>{
    const binding=snapshot.binding as Binding,request=priceRequest(query,search,binding);
    const cached:HiltonPriceResult|undefined=readHiltonCache(directory,hiltonCacheKey(binding,request),request);
    return cached?authenticatedHiltonResult(query,cached,search,true):undefined;
   }},
   async (operation,parts)=>{
    const value=await searchHiltonConnector(operation,query,search,{cacheDirectory:staging,refresh:true,diagnostic:work={}});
    const binding=operation.snapshot.binding as Binding,request=priceRequest(query,search,binding),key=hiltonCacheKey(binding,request);
    published=()=>{const raw=readHiltonCache(staging,key,request);if(raw)writeHiltonCache(parts.directory,key,raw);};
    return value;
   });
  published?.();
  return result;
 }catch(error){throw labelHiltonAccountError(labelHiltonStop(error,work?.stopped),driver?.trace);}
 finally{dispose();fs.rmSync(staging,{recursive:true,force:true});}
}
export const hiltonProviderAdapter:HotelProviderAdapter={
 assertQuerySupported:assertHiltonQuerySupported,
 search:(query,criteria,context)=>searchHilton(query,{...criteria,signal:context.signal,refresh:context.refresh,onHumanLogin:context.onHumanLogin,connector:context.connector}),
 validateEvidence: validateHiltonEvidence,
 account:hiltonAccount,
};
