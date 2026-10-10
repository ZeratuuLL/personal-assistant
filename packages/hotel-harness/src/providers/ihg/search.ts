import { createHotelHost,type HotelHost } from '../../../../browser-extension/src/hotel/host.js';
import { ihgMaxDistanceKm,ihgPriceResultMatchesRequest,type IhgPriceRequest,type IhgPriceResult } from '../../../../browser-extension/src/hotel/providers/ihg/protocol.js';
import { hotelBrowserError } from '../../browser-connection.js';
import { HotelError } from '../../errors.js';
import { defaultIhgMaxDistanceKm,validateCriteria,validateQuery } from '../../request.js';
import { validatePriceEvidence } from '../../result.js';
import { Sessions } from '../../session.js';
import { hotelCapabilities } from '../../sources.js';
import type { HotelQuery,HotelResult,SearchCriteria } from '../../types.js';
import type { HotelProvider } from '../provider.js';
import { assertIhgOrdinaryContext,ihgAccount,withIhgRecovery} from './account.js';
import {readBoundIhgOrdinaryConnection,readIhgOrdinaryRoute,type IhgOrdinaryContext } from './state.js';
import { IhgRetrievalError } from './errors.js';
import { projectIhgPriceResult,validateIhgEvidence } from './normalize.js';

export interface IhgPriceHost extends Pick<HotelHost,'wait'|'close'> {
 installation?:HotelHost['installation'];
 ihgPrices?: (request:IhgPriceRequest,signal:AbortSignal,timeout?:number)=>Promise<IhgPriceResult>;
}
export interface IhgOrdinaryDependencies {sessions?:Sessions;expectedContext?:IhgOrdinaryContext;hostFactory?:(connection:Parameters<typeof createHotelHost>[0],options?:Parameters<typeof createHotelHost>[1])=>Promise<IhgPriceHost>}


export function validateIhgOrdinarySearch(query:HotelQuery,criteria:SearchCriteria={}):void {
 validateQuery(query);validateCriteria(criteria);assertIhgQuerySupported(query);
 if(query.source!=='ihg'||query.destination.replace(/\s+/g,' ').trim()!==query.destination)throw new HotelError('INVALID_SEARCH','ihg-query');
 if(criteria.scanLimit!==undefined)throw new HotelError('INVALID_SEARCH','scan-limit-unsupported');
 if(criteria.maxDistanceKm!==undefined&&criteria.maxDistanceKm>ihgMaxDistanceKm)throw new HotelError('INVALID_SEARCH','max-distance');
}

export async function searchIhgOrdinary(query:HotelQuery,criteria:SearchCriteria&{signal?:AbortSignal}={},dependencies:IhgOrdinaryDependencies={}):Promise<HotelResult> {
 validateIhgOrdinarySearch(query,criteria);
 const sessions=dependencies.sessions??new Sessions(),route=readIhgOrdinaryRoute(query.profile,sessions);
 const controller=new AbortController(),interrupt=()=>controller.abort(),signal=criteria.signal??controller.signal;
 if(!criteria.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 try{return await sessions.locked('hilton',route.transport.profile,async()=>sessions.locked('ihg',query.profile,async()=>{
  if(dependencies.expectedContext)assertIhgOrdinaryContext(query.profile,dependencies.expectedContext,sessions);
  if(JSON.stringify(readIhgOrdinaryRoute(query.profile,sessions))!==JSON.stringify(route))throw new HotelError('PROFILE_MISMATCH');
  const bound=readBoundIhgOrdinaryConnection(query.profile,sessions),request:IhgPriceRequest={source:'ihg',profile:query.profile,action:'search-prices-v1',expected:{salt:bound.binding.salt,identityDigest:bound.binding.identityDigest},query:{destination:query.destination,checkIn:query.checkIn,checkOut:query.checkOut,adults:query.occupancy[0]!.adults,currency:'USD',payments:[...query.payments]},maxDistanceKm:criteria.maxDistanceKm??defaultIhgMaxDistanceKm,name:criteria.name??null,brand:criteria.brand??null};
  let host:IhgPriceHost|undefined,result:IhgPriceResult;
  try{host=await (dependencies.hostFactory??(async (connection,options)=>await createHotelHost(connection,options) as IhgPriceHost))(bound.connection,{expectedInstallationId:bound.binding.installationId});await host.wait(signal);if(typeof host.ihgPrices!=='function'||typeof host.installation!=='function')throw new HotelError('HOTEL_BROWSER_UPDATE_REQUIRED','hotel-ihg-search-v1');if(await host.installation(signal,bound.binding.installationId)!==bound.binding.installationId)throw new HotelError('PROFILE_MISMATCH');result=await host.ihgPrices(request,signal);if(!ihgPriceResultMatchesRequest(result,request))throw new HotelError('UNEXPECTED_RESPONSE');if(await host.installation(signal,bound.binding.installationId)!==bound.binding.installationId)throw new HotelError('PROFILE_MISMATCH');}
  finally{await host?.close();}
  if(JSON.stringify(readBoundIhgOrdinaryConnection(query.profile,sessions))!==JSON.stringify(bound)||JSON.stringify(readIhgOrdinaryRoute(query.profile,sessions))!==JSON.stringify(route))throw new HotelError('PROFILE_MISMATCH');
  if(!['complete','partial'].includes(result!.status)){const destinationFailure=result!.status==='query-unverified'&&['destination-clarify','catalog-destination-shape','catalog-destination-match','redirect','destination-proof'].includes(result!.phase);const code:{[key:string]:ConstructorParameters<typeof HotelError>[0]}={ 'signed-out':'SIGNED_OUT','identity-mismatch':'IDENTITY_MISMATCH','access-denied':'ACCESS_DENIED','rate-limited':'ACCESS_DENIED',challenge:'VERIFICATION_REQUIRED','site-changed':'SITE_CHANGED','browser-required':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'HOTEL_BROWSER_PERMISSION_REQUIRED',cancelled:'HOTEL_SEARCH_CANCELLED',timeout:'HOTEL_SEARCH_TIMEOUT','network-error':'NETWORK_ERROR','cleanup-failed':'HOTEL_CLEANUP_FAILED','query-unverified':destinationFailure?'DESTINATION_AMBIGUOUS':'SITE_CHANGED','pricing-unavailable':'PRICING_UNAVAILABLE','migration-pending':'HOTEL_BROWSER_UPDATE_REQUIRED'};throw new (result!.status==='signed-out'&&result!.phase!=='initial-account'?IhgRetrievalError:HotelError)(code[result!.status]??'SITE_CHANGED','ihg-'+result!.phase+(result!.accountStage?'-'+result!.accountStage:''));}
  const evidence=projectIhgPriceResult(query,result!,criteria);
  validatePriceEvidence(evidence,query); validateIhgEvidence(evidence,query);
  return {...evidence,version:7,accountContext:'identity-verified',rateAudience:'unverified',accountProvenance:{method:'in-operation-identity-proof',source:'ihg',profile:query.profile,capturedAt:evidence.capturedAt}};
 }));}catch(error){const mapped=hotelBrowserError(error);if(mapped.code==='LOGIN_TIMEOUT')throw new HotelError('HOTEL_SEARCH_TIMEOUT','ihg-host-timeout');if(mapped.code==='LOGIN_CANCELLED')throw new HotelError('HOTEL_SEARCH_CANCELLED','ihg-host-cancelled');throw mapped;}
 finally{if(!criteria.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}

export function assertIhgQuerySupported(query:HotelQuery):void {
 if(query.source!=='ihg')throw new HotelError('INVALID_INPUT');
 if(query.occupancy.length!==1||query.occupancy.some(room=>room.adults<1||room.adults>3||room.childAges.length))throw new HotelError('OCCUPANCY_UNSUPPORTED');
 if(query.currency!=='USD')throw new HotelError('CURRENCY_UNSUPPORTED','ihg-currency-selection-unverified');
}
export const ihgProvider:HotelProvider={
 source:'ihg',label:'IHG',capabilities:hotelCapabilities.ihg,
 assertQuerySupported:assertIhgQuerySupported,
 async search(query,criteria,context){
  validateIhgOrdinarySearch(query,criteria);
  const originalQuery=structuredClone(query),originalCriteria=structuredClone(criteria);
  return withIhgRecovery(query.profile,(expectedContext,signal)=>searchIhgOrdinary(originalQuery,{...originalCriteria,signal},{expectedContext}),{signal:context.signal});
 },
 validateEvidence: validateIhgEvidence,
 account:ihgAccount,
};
