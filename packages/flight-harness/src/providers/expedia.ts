// Expedia as a flight source. It is a direct API reached through the shared
// access coordinator: no browser route, account session, password or local
// result cache. The caller has already required the profile alias; nothing here
// creates a profile, and only `enrollContact` (device-owner setup) sets a contact.
import { checkAccess, enrollContact, failureKind, searchFlights, verificationReadyLine, type AccessFailureKind } from '../../../expedia/src/index.js';
import { startRecord } from '../../../expedia/src/evidence.js';
import { diagnosticStep } from '../diagnostics.js';
import { FlightError, type ErrorCode } from '../errors.js';
import { applyFilters, type Filters, type SearchOptions } from '../filters.js';
import { sourceCatalog } from '../sources.js';
import type { FlightSearch, SearchResult } from '../types.js';
import { ExpediaFlightMappingError, toRequest, toResult, unsupported, type ExpediaMapped } from './expedia-map.js';

/** The flight code of every shared access failure kind. 403 and 429 keep their own codes; neither is expired access. */
const failureCodes: Record<AccessFailureKind, ErrorCode> = {
  'setup-required': 'KEYCHAIN_SETUP_REQUIRED',
  'keychain-locked': 'KEYCHAIN_LOCKED',
  'invalid-record': 'ACCOUNT_BINDING_INVALID',
  busy: 'PROFILE_BUSY',
  'lock-lost': 'EXPEDIA_STORE_FAILED',
  timeout: 'EXPEDIA_STORE_FAILED',
  conflict: 'EXPEDIA_STORE_FAILED',
  'store-unavailable': 'EXPEDIA_STORE_FAILED',
  closed: 'EXPEDIA_STORE_FAILED',
  cancelled: 'LOGIN_CANCELLED',
  'login-timeout': 'LOGIN_TIMEOUT',
  'verification-failed': 'EXPEDIA_VERIFICATION_FAILED',
  'verification-required': 'ACCOUNT_VERIFICATION_REQUIRED',
  'access-expired': 'ACCOUNT_VERIFICATION_REQUIRED',
  'identity-mismatch': 'IDENTITY_MISMATCH',
  'rate-limited': 'EXPEDIA_RATE_LIMITED',
  refused: 'EXPEDIA_ACCESS_REFUSED',
  unavailable: 'EXPEDIA_UNAVAILABLE',
  network: 'EXPEDIA_NETWORK_ERROR',
  'invalid-request': 'INVALID_INPUT',
  // A flight search names airports; it has no destination to disambiguate.
  'ambiguous-destination': 'UNEXPECTED_RESPONSE',
  unexpected: 'UNEXPECTED_RESPONSE',
};

/** The shared access functions this source calls. Replaceable only from code, for controlled tests. */
export interface ExpediaAccess {
  checkAccess: typeof checkAccess;
  enrollContact: typeof enrollContact;
  searchFlights: typeof searchFlights;
}

// One request owns one AbortSignal. An interrupt aborts it, so the access module
// stops its pending call, closes its dialog and reaps its helper before this
// process ends; nothing is verified, saved or searched afterwards.
async function inRequest<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController(), cancel = () => controller.abort();
  process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
  try { return await work(controller.signal); }
  catch (error) { throw error instanceof FlightError ? error : new FlightError(failureCodes[failureKind(error)]); }
  finally { process.off('SIGINT', cancel); process.off('SIGTERM', cancel); }
}

export function createExpediaSource(access: ExpediaAccess = { checkAccess, enrollContact, searchFlights }) {
  return {
    id: 'expedia' as const,
    flow: sourceCatalog.expedia.flow,
    /** Read-only: proves the saved access with Expedia. It never requests a code, opens a dialog or saves. */
    checkAuthentication: (profile: string): Promise<void> => inRequest(signal => access.checkAccess(profile, { signal })),
    /** Device-owner setup: asks for the contact email in a private dialog and saves it. Expedia is not contacted. */
    enrollContact: (profile: string): Promise<void> => inRequest(signal => access.enrollContact(profile, { signal })),
    // The two direct-search steps below have their own names on purpose. A member that
    // shares a name with the airline adapter must share its signature: a resolver is
    // typed as either adapter, and a second `search` or `validateSearch` signature
    // would leave an overriding callback's parameters untyped.
    /**
     * Refuses a search Expedia cannot represent faithfully, by name. The caller
     * runs it before any profile, credential or provider access.
     */
    refuseUnsupported(query: FlightSearch, filters: Filters = {}): void {
      const reason = unsupported(query, filters);
      if (reason === 'operating-airline') throw new FlightError('OPERATING_AIRLINE_FILTER_UNAVAILABLE');
      if (reason) throw new FlightError('EXPEDIA_UNSUPPORTED');
    },
    /**
     * One search through the shared access coordinator, sent at most once. The
     * response is mapped with the exact request sent, then the existing local
     * filters, sort and limit apply. Nothing is read from or written to a local
     * cache, so `refresh` changes nothing here.
     */
    async searchDirect(query: FlightSearch, options: SearchOptions = {}): Promise<SearchResult> {
      const filters = options.filters ?? {};
      const request = toRequest(query, filters);
      // Private and value-free: access stages and whether the shown options agree with Expedia's response.
      const record = startRecord({ tool: 'flight', operation: 'search', profile: query.profile });
      try {
        const raw = await inRequest(signal => access.searchFlights(query.profile, request, {
          signal,
          onStage: stage => record.stage(stage),
          // The readiness line of a search waiting for its code; this same pending request resumes.
          onVerificationReady: () => console.log(verificationReadyLine(query.profile)),
        }));
        // Private and value-free: which response check refused the mapping, or that it passed.
        // Only the mapper's own closed reason is recorded; the error is rethrown unchanged.
        let mapped: ExpediaMapped;
        try { mapped = toResult(raw, request); }
        catch (error) {
          if (error instanceof ExpediaFlightMappingError) diagnosticStep(`expedia-response-${error.reason}`);
          throw error;
        }
        diagnosticStep('expedia-response-mapped');
        const result = applyFilters({ query, ...mapped }, filters);
        record.flights(raw, result.outbound.slice(0, result.displayLimit));
        return result;
      } finally { record.finish(); }
    },
  };
}
export type ExpediaSource = ReturnType<typeof createExpediaSource>;
export const expediaSource = createExpediaSource();
