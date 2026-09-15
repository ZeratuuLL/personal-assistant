import type {CaptureScope} from '../../browser-extension/src/capture-scope.js';
import path from 'node:path';
import {searchWithRecovery} from './search-recovery.js';
import {routedSearch} from './route-search.js';
import {FlightError} from './errors.js';
import type { LoginOptions } from './providers/airline-session.js';
import { SearchCache, cachedSearch } from './cache.js';
import type { SearchOptions } from './filters.js';
import { profiles } from './profile.js';
import { adapterFor } from './providers/registry.js';
import { requireSource, sourceCatalog, type SourceName } from './sources.js';
import { validateSearch } from './validation.js';
import type { FlightSearch } from './types.js';
export const listSources = () => Object.entries(sourceCatalog).map(([id,s])=>`${id} — ${s.name} · ${s.authentication} · ${s.coverage}`);
export const listProfiles = (source:SourceName) => profiles.list(requireSource(source)).map(profile=>profiles.binding(source,profile));
export const createProfile = (source:SourceName,profile:string) => profiles.create(requireSource(source),profile);
export const deleteProfile = (source:SourceName,profile:string,confirmed:boolean) => profiles.remove(requireSource(source),profile,confirmed);
export const checkAuthentication = (source:SourceName,profile:string) => {
  profiles.require(source,profile);
  return adapterFor(source).checkAuthentication(profile);
};
export const login = (source:SourceName,profile:string,options?:LoginOptions) => {
  profiles.require(source,profile);
  return adapterFor(source).login(profile,options);
};
// Dependencies are library seams for controlled integration tests, never CLI flags.
export function createSearchService(store=profiles, resolveAdapter=adapterFor) {
  return async (query:FlightSearch,options:SearchOptions={}):Promise<import('./types.js').SearchResult> => {
    validateSearch(query);
    if(!query.returnDate&&(options.filters?.returnDeparture||options.filters?.returnArrival))throw new FlightError('INVALID_INPUT');
    const source=requireSource(query.provider);
    const adapter=resolveAdapter(source);
    if (!adapter.supportsSearch) throw new FlightError('SEARCH_NOT_IMPLEMENTED');
    adapter.validateSearch?.(query);
    adapter.validateFilters?.(options.filters??{});
    const dir=store.require(source,query.profile);
    if(source!=='alaska'&&adapter.routeAdapters)return routedSearch(source,dir,query,options,adapter.routeAdapters());
    const provenance=()=>adapter.cacheProvenance(dir,query.profile);
    const cache=new SearchCache(path.join(dir,'.flight-cache'),Date.now,provenance);
    const guarded={...adapter,search:async(q:FlightSearch,capture?:CaptureScope)=>{
      const before=provenance();
      const result=await adapter.search(q,capture);
      const after=provenance();
      if(!before||after!==before)throw new FlightError('ACCOUNT_VERIFICATION_REQUIRED');
      cache.expectedWriteProvenance=after;
      return result;
    }};
    return cachedSearch(query,options,cache,
      (q,capture)=>searchWithRecovery(q,{...guarded,search:q=>guarded.search(q,capture)},()=>cache.clear()));
  };
}
export const searchFlights = createSearchService();
