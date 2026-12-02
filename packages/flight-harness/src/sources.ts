import { FlightError } from './errors.js';
export interface SourceSearchFlow {
  roundTrip: 'outbound-then-return' | 'complete-itineraries' | 'unverified';
  initialRoundTripPrice: 'starting-from' | 'itinerary' | 'unverified';
}
export const sourceCatalog = {
  alaska: { name: 'Alaska Airlines', authentication: 'background-session-and-keychain; final-human-fallback', coverage: 'initial-and-selected-outbound-returns', flow: { roundTrip: 'outbound-then-return', initialRoundTripPrice: 'starting-from' } },
  delta: { name: 'Delta Air Lines', authentication: 'background-session-and-keychain; final-human-fallback', coverage: 'experimental: cash-one-way-and-round-trip-one-adult', flow: { roundTrip: 'outbound-then-return', initialRoundTripPrice: 'starting-from' } },
  united: { name: 'United Airlines', authentication: 'background-session-and-keychain; final-human-fallback', coverage: 'experimental: cash-one-way-and-round-trip-one-adult', flow: { roundTrip: 'outbound-then-return', initialRoundTripPrice: 'starting-from' } },
} as const;
export type SourceName = keyof typeof sourceCatalog;
export function requireSource(value: string | undefined): SourceName {
  if (!value) throw new FlightError('SOURCE_REQUIRED');
  if (!Object.hasOwn(sourceCatalog,value)) throw new FlightError('UNSUPPORTED_SOURCE');
  return value as SourceName;
}
