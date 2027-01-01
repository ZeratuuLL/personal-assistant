/** The signed worker's authorization of one prepared credential entry (plan-6-final decision 2;
 * g0-contract.md section 6 and R9). The harness names the targets; the extension reports their
 * mechanical facts; this table, which ships only inside the signed worker, decides whether the
 * secret may be released to them. A sign-in page change needs no worker rebuild unless the
 * sign-in origin itself changes.
 *
 * Every check here runs before the worker reads the secret from the accessor's pipe. */
import {canonicalJson, sha256Hex} from '../../../browser-extension/src/primitives/policy.js';
import type {CredentialFacts} from '../../../browser-extension/src/primitives/wire.js';
import {preparedTicketSchema, type PreparedSource, type PreparedTicket} from '../../../browser-extension/src/hotel/connector/credentials/prepared.js';

type World = CredentialFacts['world'];
/** Per source: the origins a sign-in document, form action and submission destination may have,
 * and the worlds a fill may run in. MAIN only where the legacy fill ran there (IHG); legacy Hilton filled in ISOLATED. */
export const signInPolicy: Readonly<Record<PreparedSource, {origins: readonly string[]; worlds: readonly World[]}>> = Object.freeze({
    alaska: {origins: ['https://www.alaskaair.com', 'https://auth0.alaskaair.com'], worlds: ['ISOLATED']},
    delta: {origins: ['https://www.delta.com', 'https://signin.delta.com'], worlds: ['ISOLATED']},
    united: {origins: ['https://www.united.com'], worlds: ['ISOLATED']},
    hilton: {origins: ['https://www.hilton.com'], worlds: ['ISOLATED']},
    ihg: {origins: ['https://www.ihg.com'], worlds: ['ISOLATED', 'MAIN']},
    marriott: {origins: ['https://www.marriott.com'], worlds: ['ISOLATED']},
});
/** Identifier fields: a text-like input. A password-typed identifier is refused by the page already. */
const identifierTypes = new Set(['', 'text', 'email']);
/** The longest a prepared ticket may live: one entry, not a session. */
export const preparedTicketMaxMs = 120_000;

export const preparedRefusals = ['invalid', 'source', 'profile', 'stale', 'digest', 'top', 'origin', 'world', 'destination', 'form', 'targets', 'field-type', 'submit'] as const;
export type PreparedRefusal = typeof preparedRefusals[number];
/** `installationId` (airlines) only selects an existing joint pairing: the worker never enrolls one,
 * and the extension refuses a hello from any identity but its pinned worker. `relay`: the harness's
 * loopback relay for this one entry (airlines), reached with a one-use token. It carries only
 * signed and sealed frames, so it grants nothing by itself.
 *
 * `route: 'password'` delivers to the password extension: for every source the dispatch then names
 * its pairing and the relay. Without `route` the browser extension's route applies. */
export interface PreparedDispatch {version: 1; ticket: PreparedTicket; facts: CredentialFacts; route?: 'password'; installationId?: string; relay?: {port: number; token: string}}

const str = (v: unknown): v is string => typeof v === 'string' && v.length <= 2048;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).sort().join(',') === [...keys].sort().join(',');
function targetFacts(v: unknown, extra: string[] = []): boolean {
    return record(v) && exact(v, ['tag', 'type', 'autocomplete', 'inForm', ...extra]) && str(v.tag) && str(v.type) && str(v.autocomplete) && typeof v.inForm === 'boolean' &&
        (!extra.length || typeof v.sameForm === 'boolean');
}
/** The exact shape `credential.prepare` reports; anything else is not authorized. */
export function validFacts(v: unknown): v is CredentialFacts {
    if (!record(v) || !exact(v, ['origin', 'top', 'world', 'mode', 'submit', 'username', 'password', 'submitTarget', 'form', 'destination', 'check'])) return false;
    const form = v.form, check = v.check;
    return str(v.origin) && typeof v.top === 'boolean' && (v.world === 'ISOLATED' || v.world === 'MAIN') && (v.mode === 'native-set' || v.mode === 'keys') &&
        (v.submit === 'click' || v.submit === 'none') && (v.username === null || targetFacts(v.username)) && (v.password === null || targetFacts(v.password)) &&
        (v.submitTarget === null || targetFacts(v.submitTarget, ['sameForm'])) && str(v.destination) &&
        record(form) && exact(form, ['present', 'actionOrigin', 'method', 'target', 'baseOrigin']) && typeof form.present === 'boolean' &&
        (form.actionOrigin === null || str(form.actionOrigin)) && str(form.method) && str(form.target) && str(form.baseOrigin) &&
        (check === null || record(check) && exact(check, ['target', 'ownKeyPrefix', 'path']) && (check.target === 'username' || check.target === 'password') &&
            str(check.ownKeyPrefix) && Array.isArray(check.path) && check.path.length <= 8 && check.path.every(str));
}
export function validDispatch(v: unknown): v is PreparedDispatch {
    if (!record(v)) return false;
    const relay = v.relay;
    return exact(v, ['version', 'ticket', 'facts', ...('route' in v ? ['route'] : []), ...('installationId' in v ? ['installationId'] : []), ...('relay' in v ? ['relay'] : [])]) && v.version === 1 &&
        preparedTicketSchema.check(v.ticket) && validFacts(v.facts) && (v.installationId === undefined || typeof v.installationId === 'string' && /^[a-f0-9]{64}$/.test(v.installationId)) &&
        (relay === undefined || record(relay) && exact(relay, ['port', 'token']) && Number.isInteger(relay.port) && Number(relay.port) >= 1024 && Number(relay.port) <= 65535 &&
            typeof relay.token === 'string' && /^[a-f0-9]{64}$/.test(relay.token)) &&
        (!('route' in v) || v.route === 'password' && v.installationId !== undefined && relay !== undefined);
}
export const factsDigest = (facts: CredentialFacts): Promise<string> => sha256Hex(canonicalJson(facts));

/** Null when the entry may receive the secret; otherwise the first failed check (value-free). */
export async function authorizePrepared(dispatch: unknown, invocation: {source: string; profile: string; now?: number}): Promise<PreparedRefusal | null> {
    if (!validDispatch(dispatch)) return 'invalid';
    const {ticket, facts} = dispatch, now = invocation.now ?? Date.now();
    if (ticket.source !== invocation.source) return 'source';
    if (ticket.profile !== invocation.profile) return 'profile';
    if (ticket.expiresAt <= now || ticket.expiresAt > now + preparedTicketMaxMs) return 'stale';
    if (await factsDigest(facts) !== ticket.factsDigest) return 'digest';
    const policy = signInPolicy[ticket.source], allowed = (origin: string | null) => origin !== null && policy.origins.includes(origin);
    if (!facts.top) return 'top';
    if (!allowed(facts.origin)) return 'origin';
    if (!policy.worlds.includes(facts.world)) return 'world';
    // The form-action origin check, the same for an identifier-only step (R9).
    if (!allowed(facts.destination)) return 'destination';
    if (facts.form.present && (facts.form.actionOrigin !== null && !allowed(facts.form.actionOrigin) || facts.form.target !== '' && facts.form.target !== '_self')) return 'form';
    const wantsUser = ticket.step !== 'password', wantsPassword = ticket.step !== 'identifier';
    if ((facts.username !== null) !== wantsUser || (facts.password !== null) !== wantsPassword) return 'targets';
    if (facts.password && facts.password.type !== 'password') return 'field-type';
    if (facts.username && !identifierTypes.has(facts.username.type)) return 'field-type';
    if (facts.submit === 'click' && !facts.submitTarget) return 'submit';
    if (facts.check && facts[facts.check.target] === null) return 'targets';
    return null;
}
