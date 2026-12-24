import {exactKeys} from '../../browser-extension/src/protocol.js';
import {deltaSearchUrl, validDeltaQuery, type DeltaSearchQuery} from '../../flight-harness/src/providers/delta/search-protocol.js';
import {unitedSearchUrl, validUnitedQuery, type UnitedSearchQuery} from '../../flight-harness/src/providers/united/protocol.js';
import {flightOrigins, type FlightSource} from './destinations.js';

// The legacy (v4) wire never carries a URL. A navigation names one of these
// destinations; the incumbent extension resolves it with the same rules, so both
// peers build the same address from the same validated parameters.

const fixedDestinations = {
  'delta-home': {source: 'delta', url: 'https://www.delta.com/'},
  'delta-login': {source: 'delta', url: 'https://www.delta.com/skymiles/login'},
  // United's account page is both its sign-in entry and its account summary.
  'united-account': {source: 'united', url: 'https://www.united.com/en/us/myunited'},
  // Alaska's account identity is read on its search page, where a search also starts.
  'alaska-home': {source: 'alaska', url: 'https://www.alaskaair.com/search/'},
  'alaska-login': {source: 'alaska', url: 'https://www.alaskaair.com/account/login'},
} as const satisfies Record<string, {source: FlightSource; url: string}>;
export type FixedDestinationId = keyof typeof fixedDestinations;

export type Destination =
  | {id: FixedDestinationId}
  | {id: 'delta-search'; query: DeltaSearchQuery}
  | {id: 'united-search'; query: UnitedSearchQuery};
export type DestinationId = Destination['id'];
export const destinationIds = [...Object.keys(fixedDestinations) as FixedDestinationId[], 'delta-search', 'united-search'] as const;

export function validDestination(value: unknown): value is Destination {
  if (exactKeys(value, ['id'])) return typeof value.id === 'string' && Object.hasOwn(fixedDestinations, value.id);
  if (!exactKeys(value, ['id', 'query'])) return false;
  if (value.id === 'delta-search') return validDeltaQuery(value.query);
  return value.id === 'united-search' && validUnitedQuery(value.query);
}

export function destinationSource(destination: Destination): FlightSource {
  if (destination.id === 'delta-search') return 'delta';
  if (destination.id === 'united-search') return 'united';
  return fixedDestinations[destination.id].source;
}

// Throws on a destination that fails its guard or resolves outside its source's
// origins: a caller must never navigate on an unvalidated value.
export function destinationUrl(destination: Destination): string {
  if (!validDestination(destination)) throw new Error('Invalid flight destination');
  const url = destination.id === 'delta-search' ? deltaSearchUrl(destination.query)
    : destination.id === 'united-search' ? unitedSearchUrl(destination.query)
    : fixedDestinations[destination.id].url;
  if (!(flightOrigins[destinationSource(destination)] as readonly string[]).includes(new URL(url).origin)) {
    throw new Error('Flight destination outside its source');
  }
  return url;
}
