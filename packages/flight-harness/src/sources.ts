import { FlightError } from './errors.js';
export const sourceCatalog = {
  alaska: { name: 'Alaska Airlines', authentication: 'manual-browser-session', coverage: 'initial-results' },
} as const;
export type SourceName = keyof typeof sourceCatalog;
export function requireSource(value: string | undefined): SourceName {
  if (!value) throw new FlightError('SOURCE_REQUIRED');
  if (!Object.hasOwn(sourceCatalog,value)) throw new FlightError('UNSUPPORTED_SOURCE');
  return value as SourceName;
}
