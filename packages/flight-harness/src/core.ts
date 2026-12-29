import {routedSearch} from './route-search.js';
import {FlightError} from './errors.js';
import type { SearchOptions } from './filters.js';
import { profiles } from './profile.js';
import { adapterFor, type SourceAdapter } from './providers/registry.js';
import type { ExpediaSource } from './providers/expedia.js';
import { requireSource, sourceCatalog, type SourceName } from './sources.js';
import { validateSearch } from './validation.js';
import { labelled, type FlightSearch } from './types.js';
import { memberPricingUnavailable, type SignInCause } from './pricing.js';
export const listSources = () => Object.entries(sourceCatalog).map(([id,s])=>`${id} — ${s.name} · ${s.authentication} · ${s.coverage}`);
export const listProfiles = (source:SourceName) => profiles.list(requireSource(source)).map(profile=>profiles.binding(source,profile));
export const createProfile = (source:SourceName,profile:string) => profiles.create(requireSource(source),profile);
export const deleteProfile = (source:SourceName,profile:string,confirmed:boolean) => profiles.remove(requireSource(source),profile,confirmed);
export const checkAuthentication = (source:SourceName,profile:string) => {
  profiles.require(source,profile);
  return adapterFor(source).checkAuthentication(profile);
};
// Device-owner setup of an Expedia profile's contact. The alias must already exist;
// this never creates it, and no search or connection check ever calls it.
export const enrollExpediaContact = (profile:string) => {
  profiles.require('expedia',profile);
  return adapterFor('expedia').enrollContact(profile);
};
/** The request checks that need no account, browser or saved state. A joint browser
 * installation runs them before its account admission, so an unsupported mode
 * reports its own reason rather than an account-state refusal. */
export function validateSearchRequest(query:FlightSearch,options:SearchOptions={},resolveAdapter:(source:SourceName)=>SourceAdapter|ExpediaSource=adapterFor):SourceAdapter|ExpediaSource {
  validateSearch(query);
  if(!query.returnDate&&(options.filters?.returnDeparture||options.filters?.returnArrival))throw new FlightError('INVALID_INPUT');
  const adapter=resolveAdapter(requireSource(query.provider));
  if (adapter.id==='expedia') { adapter.refuseUnsupported(query,options.filters); return adapter; }
  if (!adapter.supportsSearch) throw new FlightError('SEARCH_NOT_IMPLEMENTED');
  adapter.validateSearch?.(query);
  adapter.validateFilters?.(options.filters??{});
  return adapter;
}
// Dependencies are library seams for controlled integration tests, never CLI flags.
export function createSearchService(store=profiles, resolveAdapter:(source:SourceName)=>SourceAdapter|ExpediaSource=adapterFor) {
  return async (query:FlightSearch,options:SearchOptions={},admission:{signInFailure?:SignInCause;visitorRequested?:boolean}={}):Promise<import('./types.js').SearchResult> => {
    const adapter=validateSearchRequest(query,options,resolveAdapter);
    const source=requireSource(query.provider);
    if (adapter.id==='expedia') {
      // A direct API: refuse unsupported restrictions first, then require the existing
      // alias without creating it, then search once. No route, browser or local cache.
      // With no profile the source uses the one Expedia profile set up here (soleProfile). Never member-priced.
      if(query.profile)store.require(source,query.profile);
      return labelled(await adapter.searchDirect(query,options),memberPricingUnavailable);
    }
    // No profile (cli.ts already applied the saved default), or a sign-in its admission already ended:
    // no profile directory at all; the search reads the site as a visitor would.
    const dir=query.profile&&!admission.signInFailure?store.require(source,query.profile):undefined;
    // Every airline searches through its fixed route; there is no other path.
    return routedSearch(adapter.id,dir,query,options,adapter.routeAdapters(),admission);
  };
}
export const searchFlights = createSearchService();
