import type {CaptureScope} from '../../../browser-extension/src/capture-scope.js';
import type {Filters} from '../filters.js';
import {FlightError} from '../errors.js';
import {profiles} from '../profile.js';
import {searchDeltaDom} from './delta-dom-search.js';
import {deltaDomQuery} from './delta-normalize.js';
import {searchUnited} from './united-search.js';
import {unitedQuery} from './united-normalize.js';
import {readAccountBinding,bindingProvenance} from '../account-binding.js';
import {readAccountConnection,readAccountProofs} from '../browser-transport.js';
import {routePolicy} from '../provider-routes.js';
import type {RoutedSearchAdapter} from '../route-search.js';
import { sourceCatalog, requireSource, type SourceName, type SourceSearchFlow } from '../sources.js';
import type { FlightSearch, SearchResult } from '../types.js';
import type { LoginOptions } from './airline-session.js';
import { deltaSession } from './delta.js';
import { unitedSession } from './united.js';
import { checkAlaskaAuthentication, loginAlaska, searchAlaska } from './alaska.js';
export interface SourceAdapter {
  id: SourceName;
  supportsSearch: boolean;
  validateSearch?(query:FlightSearch):void;
  validateFilters?(filters:Filters):void;
  flow: SourceSearchFlow;
  cacheProvenance(directory:string,profile:string):string|undefined;
  checkAuthentication(profile:string):Promise<void>;
  login(profile:string, options?:LoginOptions):Promise<void>;
  search(query:FlightSearch,capture?:CaptureScope):Promise<SearchResult>;
  routeAdapters?():readonly RoutedSearchAdapter[];
}
// These website captures expose marketing codes and optional operator names,
// but no verified operating-carrier code. Never turn that absence into no flights.
function validateOperatingAirlineFilter(filters:Filters):void {
  if(filters.airlines?.length)throw new FlightError('OPERATING_AIRLINE_FILTER_UNAVAILABLE');
}
const adapters: Record<SourceName, SourceAdapter> = {
  alaska: {id:'alaska', supportsSearch:true, flow:sourceCatalog.alaska.flow, cacheProvenance:(directory,profile)=>{const binding=readAccountBinding(directory,'alaska',profile);return binding?bindingProvenance(binding):undefined;}, checkAuthentication:checkAlaskaAuthentication, login:loginAlaska, search:searchAlaska},
  delta: {id:'delta', supportsSearch:true, validateSearch:deltaDomQuery, validateFilters:validateOperatingAirlineFilter, flow:sourceCatalog.delta.flow, ...deltaSession, search:(q,c)=>searchDeltaDom(q,profiles,{},c),routeAdapters:()=>fixedAdapters('delta')},
  united: {id:'united', supportsSearch:true, validateSearch:unitedQuery, validateFilters:validateOperatingAirlineFilter, flow:sourceCatalog.united.flow, ...unitedSession, search:(q,c)=>searchUnited(q,profiles,{},c),routeAdapters:()=>fixedAdapters('united')},
};
function fixedAdapters(source:'delta'|'united'):RoutedSearchAdapter[] {
 return routePolicy[source].map(route=>({route,
  cacheProvenance:(directory,profile)=>readAccountProofs(directory,source,profile,readAccountConnection(directory,undefined,route)).cacheProvenance,
  search:(query,capture,signal)=>(source==='delta'?searchDeltaDom:searchUnited)(query,profiles,{browser:route,routed:true,signal},capture),
 }));
}
export function adapterFor(source:SourceName):SourceAdapter { return adapters[requireSource(source)]; }
export { sourceCatalog };
