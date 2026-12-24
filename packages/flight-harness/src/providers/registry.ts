import type {Filters} from '../filters.js';
import {FlightError} from '../errors.js';
import {profiles} from '../profile.js';
import {searchDeltaDom} from './delta-dom-search.js';
import {deltaDomQuery} from './delta-normalize.js';
import {searchUnited} from './united-search.js';
import {unitedQuery} from './united-normalize.js';
import {readAccountConnection,readAccountProofs} from '../browser-transport.js';
import {routePolicy,type AccountSource} from '../provider-routes.js';
import type {RoutedSearchAdapter} from '../route-search.js';
import { sourceCatalog, requireSource, type SourceName, type SourceSearchFlow } from '../sources.js';
import type { FlightSearch } from '../types.js';
import { deltaSession } from './delta.js';
import { unitedSession } from './united.js';
import { alaskaSession, searchAlaska } from './alaska.js';
import { flightPrimitives } from '../../../credential-worker/src/extension-host.js';
import { expediaSource, type ExpediaSource } from './expedia.js';
export interface SourceAdapter {
  id: AccountSource;
  supportsSearch: boolean;
  validateSearch?(query:FlightSearch):void;
  validateFilters?(filters:Filters):void;
  flow: SourceSearchFlow;
  checkAuthentication(profile:string):Promise<void>;
  routeAdapters():readonly RoutedSearchAdapter[];
}
// These website captures expose marketing codes and optional operator names,
// but no verified operating-carrier code. Never turn that absence into no flights.
function validateOperatingAirlineFilter(filters:Filters):void {
  if(filters.airlines?.length)throw new FlightError('OPERATING_AIRLINE_FILTER_UNAVAILABLE');
}
const adapters: Record<AccountSource, SourceAdapter> = {
  alaska: {id:'alaska', supportsSearch:true, flow:sourceCatalog.alaska.flow, ...alaskaSession, routeAdapters:()=>fixedAdapters('alaska')},
  delta: {id:'delta', supportsSearch:true, validateSearch:deltaDomQuery, validateFilters:validateOperatingAirlineFilter, flow:sourceCatalog.delta.flow, ...deltaSession, routeAdapters:()=>fixedAdapters('delta')},
  united: {id:'united', supportsSearch:true, validateSearch:unitedQuery, validateFilters:validateOperatingAirlineFilter, flow:sourceCatalog.united.flow, ...unitedSession, routeAdapters:()=>fixedAdapters('united')},
};
function fixedAdapters(source:AccountSource):RoutedSearchAdapter[] {
 return routePolicy[source].map(route=>({route,
  cacheProvenance:(directory,profile)=>readAccountProofs(directory,source,profile,readAccountConnection(directory)).cacheProvenance,
  search:(query,capture,signal,mode)=>source==='alaska'?searchAlaska(query,profiles,{signal,primitives:flightPrimitives('alaska'),...mode},capture):(source==='delta'?searchDeltaDom:searchUnited)(query,profiles,{signal,...mode},capture),
 }));
}
// The airlines share the routed adapter shape; Expedia is the one direct-API source.
export function adapterFor(source:'expedia'):ExpediaSource;
export function adapterFor(source:AccountSource):SourceAdapter;
export function adapterFor(source:SourceName):SourceAdapter|ExpediaSource;
export function adapterFor(source:SourceName):SourceAdapter|ExpediaSource {
  const id=requireSource(source);
  return id==='expedia'?expediaSource:adapters[id];
}
export { sourceCatalog };
