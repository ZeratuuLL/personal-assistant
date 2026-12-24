import type {AccountSource} from './account-protocol.js';

// The flight sources and the origins each may observe or act on: permission data the
// extension and the local workflows share. The legacy wire's navigation destinations
// are built locally in `destination-urls.ts`.

export type FlightSource = AccountSource;
export const flightSources = ['delta', 'united', 'alaska'] as const satisfies readonly FlightSource[];
export function validFlightSource(value: unknown): value is FlightSource {
  return typeof value === 'string' && (flightSources as readonly string[]).includes(value);
}

// The origins an operation of each source may observe or act on. They equal the
// extension's existing host permissions; a page elsewhere is never injected.
export const flightOrigins = {
  delta: ['https://www.delta.com', 'https://signin.delta.com'],
  united: ['https://www.united.com'],
  alaska: ['https://www.alaskaair.com', 'https://auth0.alaskaair.com'],
} as const satisfies Record<FlightSource, readonly string[]>;
