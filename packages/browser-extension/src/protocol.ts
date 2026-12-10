import {accountCapabilities,routedAccountRecoveryCapability} from './account-protocol.js';
import { BridgeError } from './errors.js';
// Connection schema 1 pins wire protocol 2; device schema 2 pins wire protocol 3.
export const protocolVersion = 3;
export const capabilities = ['delta-resources', 'delta-session-probe'] as const;
export interface RequestContext { source: string; profile: string }
export interface Binding { version: number; capabilities: readonly string[]; source?: string; profile?: string }
export function binding(): Binding { return {version:protocolVersion, capabilities:[...capabilities,...accountCapabilities,routedAccountRecoveryCapability]}; }
export function legacyBinding(source: string, profile: string): Binding {
  requestContext(source,profile); return {version:2,source,profile,capabilities};
}
export const resources = [
  {label: 'document', url: 'https://www.delta.com/skymiles/login', limit: 1024 * 1024},
  {label: 'page-data', url: 'https://www.delta.com/content/dam/delta-applications/idp/idp-config.json', limit: 256 * 1024},
] as const;
export type ContentOutcome = 'html' | 'json-object' | 'unexpected' | 'unavailable' | 'too-large' | 'timeout' | 'network-error';
export interface ResourceResult {
  label: 'document' | 'page-data'; status: number; type: string; redirected: boolean;
  durationMs: number; content: ContentOutcome; formMarkers: boolean | null; keyCount: number | null;
}
export interface ResourceSummary { authentication: 'unverified'; resources: ResourceResult[] }
// A profile alias: [a-z0-9_-] segments joined by single dots, 32 characters at most.
// Source names take no dots.
export function validProfile(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 32 && /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(value);
}
export function requestContext(source: unknown, profile: unknown): RequestContext {
  if (source !== 'delta' || !validProfile(profile)) throw new BridgeError('INVALID_INPUT');
  return {source, profile};
}
export function exactKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
}
export type Operation = typeof capabilities[number];
export function requireOperation(value: unknown): Operation {
  if (value !== 'delta-resources' && value !== 'delta-session-probe') throw new BridgeError('INVALID_INPUT');
  return value;
}
export function resourceSummary(value: unknown): ResourceSummary {
  const fail = (): never => { throw new BridgeError('UNEXPECTED_RESPONSE'); };
  if (!exactKeys(value, ['authentication', 'resources']) || value.authentication !== 'unverified' ||
      !Array.isArray(value.resources) || value.resources.length !== 2) return fail();
  const rows = value.resources as unknown[];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!exactKeys(r, ['label','status','type','redirected','durationMs','content','formMarkers','keyCount']) ||
        r.label !== resources[i]!.label || !Number.isInteger(r.status) || Number(r.status) < 0 || Number(r.status) > 599 ||
        !['basic','cors','default','opaque','opaqueredirect','error'].includes(String(r.type)) ||
        typeof r.redirected !== 'boolean' || !Number.isInteger(r.durationMs) || Number(r.durationMs) < 0 || Number(r.durationMs) > 60000 ||
        !['html','json-object','unexpected','unavailable','too-large','timeout','network-error'].includes(String(r.content))) return fail();
    if (r.content === 'html') {
      if (i !== 0 || typeof r.formMarkers !== 'boolean' || r.keyCount !== null) return fail();
    } else if (r.content === 'json-object') {
      if (i !== 1 || r.formMarkers !== null || !Number.isInteger(r.keyCount) || Number(r.keyCount) < 0 || Number(r.keyCount) > 10000) return fail();
    } else if (r.formMarkers !== null || r.keyCount !== null) return fail();
    if (['opaque','opaqueredirect'].includes(String(r.type)) && r.content !== 'unavailable') return fail();
    if (r.status === 0 && !['unavailable','timeout','network-error'].includes(String(r.content))) return fail();
  }
  return value as unknown as ResourceSummary;
}

export const stateOutcomes = {
  COMPLETED: 'authorization-completed',
  IDENTIFIER_REQUIRED: 'credentials-requested',
  USERNAME_PASSWORD_REQUIRED: 'credentials-requested',
  DEVICE_PROFILE_REQUIRED: 'device-step-required',
  REMEMBERED_DEVICE_DETAILS: 'device-step-required',
  AUTHENTICATION_REQUIRED: 'verification-required',
  ONE_TIME_DEVICE_OTP_INPUT_REQUIRED: 'verification-required',
  ONE_TIME_DEVICE_OTP_METHOD_TYPE_INPUT_REQUIRED: 'verification-required',
  FAILED: 'authorization-unavailable',
} as const;
export type ProviderState = keyof typeof stateOutcomes;
const failureOutcomes = ['provider-changed', 'configuration-changed', 'http-error',
  'redirect-required', 'unexpected-content', 'too-large', 'timeout', 'network-error'] as const;
export type ProbeOutcome = typeof stateOutcomes[ProviderState] | typeof failureOutcomes[number];
export interface SessionProbe {
  authentication: 'unverified'; outcome: ProbeOutcome;
  stage: 'common-config' | 'flight-config' | 'authorization'; status: number;
  providerState: ProviderState | null; durationMs: number;
}
export function knownState(value: unknown): value is ProviderState {
  return typeof value === 'string' && Object.hasOwn(stateOutcomes, value);
}
export function sessionProbe(value: unknown): SessionProbe {
  const fail = (): never => { throw new BridgeError('UNEXPECTED_RESPONSE'); };
  if (!exactKeys(value, ['authentication','outcome','stage','status','providerState','durationMs']) ||
      value.authentication !== 'unverified' || !['common-config','flight-config','authorization'].includes(String(value.stage)) ||
      !Number.isInteger(value.status) || Number(value.status) < 0 || Number(value.status) > 599 ||
      !Number.isInteger(value.durationMs) || Number(value.durationMs) < 0 || Number(value.durationMs) > 65000) return fail();
  if (value.providerState !== null) {
    if (!knownState(value.providerState) || value.outcome !== stateOutcomes[value.providerState] ||
        value.stage !== 'authorization' || value.status !== 200) return fail();
  } else if (!failureOutcomes.includes(value.outcome as typeof failureOutcomes[number])) return fail();
  if (value.outcome === 'configuration-changed' && value.stage === 'authorization') return fail();
  return value as unknown as SessionProbe;
}
export function commandPolicy(kind: 'check' | 'probe-session') {
  const operation: Operation = kind === 'check' ? 'delta-resources' : 'delta-session-probe';
  return {
    operation,
    timeoutMs: kind === 'check' ? 55000 : 75000,
    require(value: unknown): Operation {
      if (requireOperation(value) !== operation) throw new BridgeError('INVALID_INPUT');
      return operation;
    },
    result(value: unknown): ResourceSummary | SessionProbe {
      return kind === 'check' ? resourceSummary(value) : sessionProbe(value);
    },
  };
}
