import { FlightError } from '../errors.js';
export const bridgeOperations = ['inspect','open-login','open-search'] as const;
export type BridgeOperation = typeof bridgeOperations[number];
export interface PageSummary {
  page: 'booking' | 'results' | 'login' | 'unknown';
  session: 'authenticated' | 'signed-out' | 'challenge' | 'unknown';
  loginForm: boolean;
  searchForm: boolean;
  errorShown: boolean;
}
export function requireBridgeOperation(value: unknown): BridgeOperation {
  if (typeof value !== 'string' || !bridgeOperations.includes(value as BridgeOperation)) throw new FlightError('INVALID_INPUT');
  return value as BridgeOperation;
}
export function pageSummary(value: unknown): PageSummary {
  if (!value || typeof value !== 'object') throw new FlightError('UNEXPECTED_RESPONSE');
  const v=value as Record<string,unknown>;
  if (!['booking','results','login','unknown'].includes(String(v.page)) ||
      !['authenticated','signed-out','challenge','unknown'].includes(String(v.session)) ||
      typeof v.loginForm !== 'boolean' || typeof v.searchForm !== 'boolean' || typeof v.errorShown !== 'boolean') throw new FlightError('UNEXPECTED_RESPONSE');
  // Copy only these fields: an extension response cannot forward account text.
  return {page:v.page as PageSummary['page'],session:v.session as PageSummary['session'],
    loginForm:v.loginForm,searchForm:v.searchForm,errorShown:v.errorShown};
}
