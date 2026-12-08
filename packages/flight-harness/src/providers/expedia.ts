// Expedia as a flight source. It is a direct API reached through the shared
// access coordinator: no browser route, account session, password or local
// result cache. The caller has already required the profile alias; nothing here
// creates a profile, and only `enrollContact` (device-owner setup) sets a contact.
import { checkAccess, enrollContact, failureKind, type AccessFailureKind } from '../../../expedia/src/index.js';
import { FlightError, type ErrorCode } from '../errors.js';
import { sourceCatalog } from '../sources.js';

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

export function createExpediaSource(access: ExpediaAccess = { checkAccess, enrollContact }) {
  return {
    id: 'expedia' as const,
    flow: sourceCatalog.expedia.flow,
    /** Read-only: proves the saved access with Expedia. It never requests a code, opens a dialog or saves. */
    checkAuthentication: (profile: string): Promise<void> => inRequest(signal => access.checkAccess(profile, { signal })),
    /** Device-owner setup: asks for the contact email in a private dialog and saves it. Expedia is not contacted. */
    enrollContact: (profile: string): Promise<void> => inRequest(signal => access.enrollContact(profile, { signal })),
  };
}
export type ExpediaSource = ReturnType<typeof createExpediaSource>;
export const expediaSource = createExpediaSource();
