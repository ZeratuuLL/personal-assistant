import type {ProfileStore} from '../profile.js';
import type {FlightSearch, SearchResult} from '../types.js';
import type {AccountSource} from '../provider-routes.js';
/** The request's profile name on a signed-out run with no profile: the lane requests carry a valid
 * name for their diagnostics only; no account is read or checked for it. */
export const visitorProfile = 'visitor';
/** The search's working scope: the profile's lock and directory, or, signed out, none at all (no
 * profile directory, binding, proof or Keychain read; the source's lane still runs one search at a time). */
export function searchScope<T>(store: ProfileStore, source: AccountSource, profile: string, signedOut: boolean | undefined, work: (directory: string) => Promise<T>): Promise<T> {
  return signedOut ? work('') : store.withLock(source, profile, work);
}
/** A signed-out search whose price request the site refused for want of a sign-in (an HTTP 401): an
 * empty result for this payment type, never a lost session. Its words say these prices were not
 * read, never that the site has none (main's wording rule, 2026-12-23). */
export function pricesNotShownSignedOut(query: FlightSearch): SearchResult {
  return {...noResults(query), pricesNotRead: true,
    warnings: [`${query.points ? 'Points' : 'Cash'} prices were not read: the site answered this price request only for a signed-in account.`]};
}
/** A search the site answered with no flights. */
export function noResults(query: FlightSearch, captureFilters?: SearchResult['captureFilters']): SearchResult {
  return {query, outbound: [], searchedAt: new Date().toISOString(), warnings: [], coverage: query.outboundFlight ? 'return-results' : 'initial-results', ...(captureFilters ? {captureFilters} : {})};
}
