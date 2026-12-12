import {routedSearch} from './route-search.js';
import {FlightError} from './errors.js';
import type { LoginOptions } from './providers/airline-session.js';
import type { SearchOptions } from './filters.js';
import { profiles } from './profile.js';
import { adapterFor, type SourceAdapter } from './providers/registry.js';
import type { ExpediaSource } from './providers/expedia.js';
import type { AccountSource } from './provider-routes.js';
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
export const login = (source:AccountSource,profile:string,options?:LoginOptions) => {
  profiles.require(source,profile);
  return adapterFor(source).login(profile,options);
};
// Device-owner setup of an Expedia profile's contact. The alias must already exist;
// this never creates it, and no search or connection check ever calls it.
export const enrollExpediaContact = (profile:string) => {
  profiles.require('expedia',profile);
  return adapterFor('expedia').enrollContact(profile);
};
// Dependencies are library seams for controlled integration tests, never CLI flags.
export function createSearchService(store=profiles, resolveAdapter:(source:SourceName)=>SourceAdapter|ExpediaSource=adapterFor) {
  return async (query:FlightSearch,options:SearchOptions={}):Promise<import('./types.js').SearchResult> => {
    validateSearch(query);
    if(!query.returnDate&&(options.filters?.returnDeparture||options.filters?.returnArrival))throw new FlightError('INVALID_INPUT');
    const source=requireSource(query.provider);
    const adapter=resolveAdapter(source);
    if (adapter.id==='expedia') {
      // A direct API: refuse unsupported restrictions first, then require the existing
      // alias without creating it, then search once. No route, browser or local cache.
      adapter.refuseUnsupported(query,options.filters);
      store.require(source,query.profile);
      return adapter.searchDirect(query,options);
    }
    if (!adapter.supportsSearch) throw new FlightError('SEARCH_NOT_IMPLEMENTED');
    adapter.validateSearch?.(query);
    adapter.validateFilters?.(options.filters??{});
    const dir=store.require(source,query.profile);
    // Every airline searches through its fixed route; there is no other path.
    return routedSearch(adapter.id,dir,query,options,adapter.routeAdapters());
  };
}
export const searchFlights = createSearchService();
