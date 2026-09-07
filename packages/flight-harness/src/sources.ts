import { FlightError } from './errors.js';
export interface SourceSearchFlow {
  roundTrip: 'outbound-then-return' | 'complete-itineraries';
  initialRoundTripPrice: 'starting-from' | 'itinerary';
}
export const sourceCatalog = {
  alaska: { name: 'Alaska Airlines', authentication: 'manual-browser-session', coverage: 'initial-and-selected-outbound-returns', flow: { roundTrip: 'outbound-then-return', initialRoundTripPrice: 'starting-from' } },
} as const;
export type SourceName = keyof typeof sourceCatalog;
export function requireSource(value: string | undefined): SourceName {
  if (!value) throw new FlightError('SOURCE_REQUIRED');
  if (!Object.hasOwn(sourceCatalog,value)) throw new FlightError('UNSUPPORTED_SOURCE');
  return value as SourceName;
}
