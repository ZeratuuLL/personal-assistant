/** The per-source request policy (g0-contract.md section 4): its schema, canonical digest and
 * the extension's acceptance check. The policy is reviewed local data
 * (packages/browser-policy/sources/<source>.json), loaded only by the generic loader, delivered
 * once per authenticated connection for that connection's own lane, and frozen. The extension
 * intersects it with the packaged source-to-origin list and the manifest's host_permissions;
 * any widening refuses that lane's policy only. */
import * as s from '../hotel/connector/schema.js';
import {commandClasses, type CommandClass} from './wire.js';
import {sourceOrigins, validSourceId, type RequestUse, type SourceId} from './source-origins.js';
import {isAuthenticated, type AuthenticatedSession} from './handshake.js';

export type ExportMode = 'body' | 'status' | 'sealed';
/** A body path segment: an own key, an array index, `'*'` (every own index of an array), or
 * `{table: n}` (R1): the current value is an indexed reference table; continue at entry `n`, and
 * from there every integer value met on the path is a reference into that same table. */
export type BodySegment = string | number | {table: number};
export type BodyPath = BodySegment[];
export type BodyFormat = 'json' | 'ndjson';
/** Identifier fields local code may digest with its own proof salt (R3). All present values
 * must agree. Read from the body before export redaction; never exported. */
export interface DigestField {id: string; paths: BodyPath[]; format?: BodyFormat}
/** A field local code may classify by kind (R3). `boolean: true` lets the result say true or
 * false; every other field reports kinds only. */
export interface ClassifyField {id: string; path: BodyPath; format?: BodyFormat; boolean?: true}
/** Export redaction (R2): own properties named in `keys` are removed at any depth before any
 * export; inside each `tables` path, entries no longer reachable from entry 0 are pruned. */
export interface DropRule {keys: string[]; tables?: BodyPath[]}
export interface ObserveRule {id: string; origin: string; path: string; methods: string[]; export: ExportMode; maxBodyBytes: number;
    drop?: DropRule; digests?: DigestField[]; classify?: ClassifyField[]}
export type BindingSource = {global: string[]} | {sessionStorage: string} | {localStorage: string} | {cookie: string; path?: string[]};
export type BindingTarget = {header: string} | {query: string} | {bodyPath: (string | number)[]};
export type BindingScalar = string | number | boolean | null;
/** A value-free predicate on a JSON binding source (H2), checked in the page before any send:
 * pass, or `binding-refused`. Never on a path that is also bound into a request. */
export type BindingRequire = {path: string[]} & ({equals: BindingScalar} | {oneOf: BindingScalar[]} | {noneOf: BindingScalar[]});
export interface PageBinding {from: BindingSource; to: BindingTarget; maxLength: number; require?: BindingRequire[]}
export interface RedirectRule {origin: string; path: string}
/** A response header the result may carry (R4); a value outside its shape is withheld. */
export interface ResponseHeader {name: string; charset: 'digits' | 'alnum' | 'token' | 'printable'; maxLength: number}
export interface RequestRule {
    id: string; origin: string; path: string; methods: string[]; headers: string[];
    credentials: 'include' | 'omit' | 'same-origin'; redirects: RedirectRule[]; export: ExportMode; maxBodyBytes: number; bind: PageBinding[];
    responseHeaders?: ResponseHeader[]; drop?: DropRule; digests?: DigestField[]; classify?: ClassifyField[];
}
export interface SourcePolicy {
    version: 1; source: SourceId; documents: string[]; classes: CommandClass[];
    observe: ObserveRule[]; request: RequestRule[];
    pageValues: {readable: string[][]; bindable: string[][]};
}
export interface PolicyEnvelope {type: 'policy'; source: SourceId; policy: SourcePolicy; digest: string}

const origin = s.schema<string>(v => {
    if (typeof v !== 'string' || v.length > 256) return false;
    try { const u = new URL(v); return u.protocol === 'https:' && u.origin === v; } catch { return false; }
});
/** A path pattern: an exact absolute path, or a prefix ending in a single trailing `*`. */
const pathPattern = s.text(512, 1, /^\/[^\s*?#]*\*?$/);
const ruleId = s.text(64, 1, /^[a-z][a-z0-9.-]*$/);
const method = s.enumeration(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const key = s.text(64, 1, /^[A-Za-z0-9_$.-]+$/);
const valuePath = s.array(key, 8, 1);
const exportMode = s.enumeration(['body', 'status', 'sealed']);
const bodyBytes = s.integer(1, 4 * 1024 * 1024);
const headerName = s.text(64, 1, /^[a-z0-9-]+$/);
const binding = s.object({
    from: s.union(s.object({global: valuePath}), s.object({sessionStorage: key}), s.object({localStorage: key}),
        s.object({cookie: s.text(64, 1, /^[A-Za-z0-9_.-]+$/), path: s.optional(s.array(key, 8, 1))})),
    to: s.union(s.object({header: headerName}), s.object({query: key}), s.object({bodyPath: s.array(s.union(key, s.integer(0, 999)), 8, 1)})),
    maxLength: s.integer(1, 4096),
    require: s.optional(s.array(s.union(
        s.object({path: s.array(key, 8, 1), equals: s.union(s.text(256), s.number, s.boolean, s.literal(null))}),
        s.object({path: s.array(key, 8, 1), oneOf: s.array(s.union(s.text(256), s.number, s.boolean, s.literal(null)), 16, 1)}),
        s.object({path: s.array(key, 8, 1), noneOf: s.array(s.union(s.text(256), s.number, s.boolean, s.literal(null)), 16, 1)})), 8, 1))});
/** Response header names no rule may allowlist (R4): authentication, cookie and session-like
 * names. The same floor refuses the policy file at local load and at extension acceptance, and
 * the extension filters again before export. */
export function deniedHeaderName(name: string): boolean {
    return ['set-cookie', 'set-cookie2', 'cookie', 'authorization', 'proxy-authorization', 'www-authenticate', 'proxy-authenticate'].includes(name)
        || /token|auth|session|cookie|key|secret|password|csrf|xsrf|signature|credential/.test(name);
}
export const bodySegment = s.union(key, s.integer(0, 99_999), s.literal('*'), s.object({table: s.integer(0, 99_999)}));
export const bodyPath = s.array(bodySegment, 12, 1);
export const bodyFormat = s.optional(s.enumeration(['json', 'ndjson']));
const fieldId = s.text(64, 1, /^[a-z][a-z0-9.-]*$/);
const bodyReads = {
    drop: s.optional(s.object({keys: s.array(key, 16, 1), tables: s.optional(s.array(bodyPath, 4, 1))})),
    digests: s.optional(s.array(s.object({id: fieldId, paths: s.array(bodyPath, 8, 1), format: bodyFormat}), 8, 1)),
    classify: s.optional(s.array(s.object({id: fieldId, path: bodyPath, format: bodyFormat, boolean: s.optional(s.literal(true))}), 16, 1)),
};
const responseHeader = s.object({name: headerName, charset: s.enumeration(['digits', 'alnum', 'token', 'printable']), maxLength: s.integer(1, 1024)});
const sourcePolicySchema = s.object({
    version: s.literal(1), source: s.schema<SourceId>(validSourceId), documents: s.array(origin, 8, 1), classes: s.array(s.enumeration(commandClasses), commandClasses.length),
    observe: s.array(s.object({id: ruleId, origin, path: pathPattern, methods: s.array(method, 5, 1), export: exportMode, maxBodyBytes: bodyBytes, ...bodyReads}), 32),
    request: s.array(s.object({id: ruleId, origin, path: pathPattern, methods: s.array(method, 5, 1), headers: s.array(headerName, 16),
        credentials: s.enumeration(['include', 'omit', 'same-origin']), redirects: s.array(s.object({origin, path: pathPattern}), 8), export: exportMode, maxBodyBytes: bodyBytes, bind: s.array(binding, 8),
        responseHeaders: s.optional(s.array(responseHeader, 8, 1)), ...bodyReads}), 32),
    pageValues: s.object({readable: s.array(valuePath, 32), bindable: s.array(valuePath, 32)}),
});
const overlaps = (a: readonly string[], b: readonly string[]) => a.every((k, i) => i >= b.length || b[i] === k) || b.every((k, i) => i >= a.length || a[i] === k);
/** Schema plus the cross-field rules: unique rule ids; readable and bindable page values
 * disjoint (no path is a prefix of the other); every global binding names a bindable path. */
export function validSourcePolicy(value: unknown): value is SourcePolicy {
    if (!sourcePolicySchema.check(value)) return false;
    const ids = [...value.observe.map(r => r.id), ...value.request.map(r => r.id)];
    if (new Set(ids).size !== ids.length || new Set(value.classes).size !== value.classes.length) return false;
    if (value.pageValues.readable.some(r => value.pageValues.bindable.some(b => overlaps(r, b)))) return false;
    for (const rule of [...value.observe, ...value.request]) {
        const fields = [...rule.digests ?? [], ...rule.classify ?? []].map(f => f.id);
        if (new Set(fields).size !== fields.length) return false;
        // Reads and redaction need a body the page keeps.
        if (rule.export === 'status' && (rule.drop || rule.digests || rule.classify)) return false;
    }
    // H2: predicates apply to a JSON cookie source and never to a path any rule binds out, so a
    // predicate cannot become a guessing oracle for an identifier.
    const prefix = (a: readonly string[], b: readonly string[]) => a.every((k, i) => b[i] === k);
    const bound = value.request.flatMap(r => r.bind).flatMap(b => 'cookie' in b.from && b.from.path ? [{cookie: b.from.cookie, path: b.from.path}] : []);
    for (const b of value.request.flatMap(r => r.bind)) {
        if (!b.require) continue;
        if (!('cookie' in b.from) || !b.from.path) return false;
        const cookie = b.from.cookie;
        if (b.require.some(r => bound.some(x => x.cookie === cookie && (prefix(x.path, r.path) || prefix(r.path, x.path))))) return false;
    }
    for (const rule of value.request) {
        const names = (rule.responseHeaders ?? []).map(h => h.name);
        if (new Set(names).size !== names.length || names.some(deniedHeaderName)) return false;
    }
    return value.request.every(rule => rule.bind.every(b => !('global' in b.from) || value.pageValues.bindable.some(p => JSON.stringify(p) === JSON.stringify((b.from as {global: string[]}).global))));
}
/** Deterministic JSON (sorted object keys) used for the digest on both sides. */
export function canonicalJson(value: unknown): string {
    if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
    if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonicalJson((value as Record<string, unknown>)[k])).join(',') + '}';
    return JSON.stringify(value);
}
export async function sha256Hex(text: string): Promise<string> {
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), b => b.toString(16).padStart(2, '0')).join('');
}
export const policyDigest = (policy: SourcePolicy): Promise<string> => sha256Hex(canonicalJson(policy));
export function pathMatches(pattern: string, path: string): boolean {
    return pattern.endsWith('*') ? path.startsWith(pattern.slice(0, -1)) : path === pattern;
}
/** The manifest host_permissions as exact origins (`https://host/*` patterns only). */
export function hostOrigins(hostPermissions: readonly string[]): string[] {
    return hostPermissions.flatMap(p => /^https:\/\/[a-z0-9.-]+\/\*$/.test(p) ? [p.slice(0, -2)] : []);
}

/** The accepted, frozen policy of one lane on one authenticated session. Only `acceptPolicy`
 * creates one; executors refuse any other object. */
export interface VerifiedPolicy {readonly source: SourceId; readonly policy: SourcePolicy; readonly digest: string; readonly session: AuthenticatedSession}
const verified = new WeakSet<VerifiedPolicy>();
const accepted = new WeakSet<AuthenticatedSession>();
export const isVerifiedPolicy = (value: unknown): value is VerifiedPolicy => typeof value === 'object' && value !== null && verified.has(value as VerifiedPolicy);
function deepFreeze<T>(value: T): T {
    if (value && typeof value === 'object') { for (const v of Object.values(value)) deepFreeze(v); Object.freeze(value); }
    return value;
}
/** R10: whether a lane's permission data lets a policy rule use `origin` for `use`: the origin is
 * one of its `requests` origins, and a request-only origin is declared for that use. */
export function requestOriginUsable(bound: {requests: readonly string[]; requestOnly: Readonly<Record<string, readonly RequestUse[]>>}, origin: string, use: RequestUse): boolean {
    return bound.requests.includes(origin) && (!Object.hasOwn(bound.requestOnly, origin) || bound.requestOnly[origin]!.includes(use));
}
export type PolicyAcceptance = {ok: true; policy: VerifiedPolicy} | {ok: false; code: 'policy-invalid' | 'wrong-lane'};
/** The extension's one acceptance point. A session accepts exactly one policy, for its own lane;
 * a second delivery (substitution) is refused and leaves the first in force. */
export async function acceptPolicy(options: {session: unknown; envelope: unknown; hostPermissions: readonly string[]}): Promise<PolicyAcceptance> {
    const {session, envelope} = options;
    if (!isAuthenticated(session)) return {ok: false, code: 'policy-invalid'};
    if (accepted.has(session)) return {ok: false, code: 'policy-invalid'};
    const e = envelope as Partial<PolicyEnvelope> | null;
    if (!e || typeof e !== 'object' || e.type !== 'policy' || Object.keys(e).length !== 4 || typeof e.digest !== 'string') return {ok: false, code: 'policy-invalid'};
    if (e.source !== session.lane || !validSourcePolicy(e.policy) || e.policy.source !== session.lane) return {ok: false, code: e.source !== session.lane ? 'wrong-lane' : 'policy-invalid'};
    const policy = structuredClone(e.policy);
    if (await policyDigest(policy) !== e.digest) return {ok: false, code: 'policy-invalid'};
    const bound = sourceOrigins[session.lane], hosts = hostOrigins(options.hostPermissions);
    const documents = (bound.documents as readonly string[]).filter(o => hosts.includes(o)), requests = bound.requests as readonly string[];
    if (!policy.documents.every(o => documents.includes(o))) return {ok: false, code: 'policy-invalid'};
    // R10: a request-only origin serves only its declared uses and never as a document.
    const only = bound.requestOnly as Readonly<Record<string, readonly RequestUse[]>>;
    const usable = (origin: string, use: RequestUse) => requestOriginUsable({requests, requestOnly: only}, origin, use);
    if (policy.documents.some(o => Object.hasOwn(only, o))) return {ok: false, code: 'policy-invalid'};
    if (!policy.observe.every(r => usable(r.origin, 'observe')) || !policy.request.every(r => usable(r.origin, 'send'))) return {ok: false, code: 'policy-invalid'};
    if (!policy.request.every(r => r.redirects.every(d => usable(d.origin, 'send')))) return {ok: false, code: 'policy-invalid'};
    accepted.add(session);
    const value: VerifiedPolicy = deepFreeze({source: session.lane, policy, digest: e.digest, session});
    verified.add(value);
    return {ok: true, policy: value};
}
