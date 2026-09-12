import {BodyLimit, readBounded} from './operations.js';
import {knownState, sessionProbe, stateOutcomes, type SessionProbe, type ProbeOutcome} from './protocol.js';

// Public application constants, traced in docs/plans/browser-extension-session.md.
export const commonConfigUrl = 'https://www.delta.com/content/dam/delta-applications/login/auth-config.json';
export const flightConfigUrl = 'https://www.delta.com/content/www/en_US/config/sfaf-config-v4.commonconfig.json';
export const authorizationUrl = 'https://signin.delta.com/as/authorization.oauth2';
const shoppingClient = 'xz3hnwb67dvpC42ysjma8ulR';
const commonStrings = {
  PING_DOMAIN: 'https://signin.delta.com', OAUTH2: '/as/authorization.oauth2?',
  CLIENT_ID: 'client_id', CLIENT_ID_VALUE: 'deltacom',
  SCOPE: 'scope', SCOPE_VALUE: 'openid', SCOPE_VALUE_RM: 'openid',
  RESPONSE_TYPE: 'response_type', RESPONSE_TYPE_VALUE: 'code',
  RESPONSE_MODE: 'response_mode', RESPONSE_MODE_VALUE: 'pi.flow',
  CODE_CHALLENGE_METHOD: 'code_challenge_method', CODE_CHALLENGE_METHOD_VALUE: 'S256',
  CODE_CHALLENGE: 'code_challenge', VERSION_PARAMETER: 'v', VERSION_PARAMETER_RBA_LEARNING_VALUE: '4L',
} as const;
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function sameStrings(value: unknown, expected: Record<string, string>): boolean {
  return object(value) && Object.entries(expected).every(([key, literal]) =>
    typeof value[key] === 'string' && value[key].length <= 128 && value[key] === literal);
}
function commonMatches(value: unknown): boolean {
  return object(value) && sameStrings(value, commonStrings) &&
    value.enableRBA === true && value.enableRBALearning === true && Array.isArray(value.RBA_APPS) &&
    value.RBA_APPS.length <= 128 && value.RBA_APPS.every(v => typeof v === 'string' && v.length <= 64) &&
    value.RBA_APPS.includes('shopping-slice');
}
function flightMatches(value: unknown): boolean {
  if (!object(value) || !object(value.SFAF) || !object(value.SFAF.APP_CONFIGURATIONS)) return false;
  return sameStrings(value.SFAF.APP_CONFIGURATIONS.authConfig, {
    CLIENT_ID_VALUE: shoppingClient, SCOPE_VALUE: 'openid', SCOPE_VALUE_RM: 'openid',
  });
}
class ProbeFailure extends Error {
  constructor(readonly outcome: ProbeOutcome) { super(outcome); }
}
async function jsonResponse(response: Response, limit: number, signal: AbortSignal): Promise<unknown> {
  if (['opaque','opaqueredirect'].includes(response.type)) throw new ProbeFailure('redirect-required');
  if (response.redirected || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel(); throw new ProbeFailure('redirect-required');
  }
  if (response.status !== 200) { await response.body?.cancel(); throw new ProbeFailure('http-error'); }
  const mime = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (mime !== 'application/json' && !mime.endsWith('+json')) {
    await response.body?.cancel(); throw new ProbeFailure('unexpected-content');
  }
  const body = await readBounded(response, limit, signal);
  try { return JSON.parse(body); } catch { throw new ProbeFailure('provider-changed'); }
}
async function challenge(): Promise<string> {
  const bytes = crypto.getRandomValues(new Uint8Array(64));
  const verifier = Array.from(bytes, b => b.toString(16).padStart(2,'0')).join('');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
}
export async function probeSession(fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<SessionProbe> {
  const started = Date.now(), total = AbortSignal.timeout(65000);
  const operationSignal = signal ? AbortSignal.any([signal,total]) : total;
  const result: SessionProbe = {authentication:'unverified', outcome:'provider-changed',
    stage:'common-config', status:0, providerState:null, durationMs:0};
  let hop: AbortSignal | undefined;
  const request = async (url: string, limit: number, headers?: Record<string,string>) => {
    hop = AbortSignal.timeout(20000);
    const combined = AbortSignal.any([operationSignal,hop]); combined.throwIfAborted();
    const response = await fetcher(url, {method:'GET', credentials:'include', redirect:'manual', cache:'no-store',
      signal:combined, ...(headers ? {headers} : {})});
    result.status = response.status;
    return jsonResponse(response,limit,combined);
  };
  try {
    if (!commonMatches(await request(commonConfigUrl, 256 * 1024))) throw new ProbeFailure('configuration-changed');
    result.stage = 'flight-config'; result.status = 0;
    if (!flightMatches(await request(flightConfigUrl, 1024 * 1024))) throw new ProbeFailure('configuration-changed');
    result.stage = 'authorization'; result.status = 0;
    // Only pinned literals enter the URL. Configuration is a drift gate, never routing data.
    const url = new URL(authorizationUrl);
    url.search = new URLSearchParams({client_id:shoppingClient, response_type:'code', scope:'openid',
      response_mode:'pi.flow', code_challenge_method:'S256', code_challenge:await challenge(), v:'4L'}).toString();
    const data = await request(url.href,64 * 1024, {'Content-Type':'application/vnd.pingidentity.initiateOAuthAuthorization+json',
      'X-XSRF-Header':'PingFederate'});
    if (!object(data) || !knownState(data.status)) throw new ProbeFailure('provider-changed');
    if (data.status === 'COMPLETED' && (!object(data.authorizeResponse) || typeof data.authorizeResponse.code !== 'string' ||
        data.authorizeResponse.code.length === 0 || data.authorizeResponse.code.length > 4096)) throw new ProbeFailure('provider-changed');
    result.providerState = data.status; result.outcome = stateOutcomes[data.status];
    // Codes/flow IDs/account fields are never copied, exchanged, persisted or returned.
  } catch (error) {
    signal?.throwIfAborted();
    result.outcome = error instanceof BodyLimit ? 'too-large' : operationSignal.aborted || hop?.aborted ? 'timeout' :
      error instanceof ProbeFailure ? error.outcome : 'network-error';
  }
  result.durationMs = Math.min(65000,Math.max(0,Date.now()-started));
  return sessionProbe(result);
}
