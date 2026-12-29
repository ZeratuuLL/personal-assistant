/** Marriott account reads for the browser-primitives build (requirement 0), moved from the
 * extension's registry endpoints and capture/marriott.ts / capture/marriott-login.ts: userDetails and
 * the session read through the reviewed request rules (`sources/marriott.json`), classified here into
 * the same closed facts the account proof used; and the account-auth observer's records classified by
 * path. Identity values never reach local code: the rules export `sealed`, and only salted digests
 * and their shape (`network.digest`) and the declared fields' kinds (`network.classify`) are read. */
import {digestOf, newSalt} from '../hilton/recognition.js';
import type {CommandParams, CommandResults, NetworkRecord} from '../../../../browser-extension/src/primitives/wire.js';
import {marriottOrigin} from './site.js';

export type Fact = {id: string; value: string | number};
/** The grant commands these reads use. */
export interface AccountCalls {
    send(params: CommandParams['request.send']): Promise<CommandResults['request.send']>;
    digest(params: CommandParams['network.digest']): Promise<CommandResults['network.digest']>;
    classify(params: CommandParams['network.classify']): Promise<CommandResults['network.classify']>;
}
export const marriottAccountRules = {
    'marriott.identity': {url: marriottOrigin + '/mi/phoenix-account-auth/v2/userDetails', headers: {}},
    // The registered compatibility variant: the same read with only an Accept header.
    'marriott.session': {url: marriottOrigin + '/mi/phoenix-gateway/session', headers: {accept: 'application/json'}},
} as const;
const json = (mime: string) => /^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(mime);
/** One declared field's kind (a single path gives one kind). */
const kindOf = (found: CommandResults['network.classify'], field: string) => found.fields[field]?.[0] ?? 'absent';

/** One userDetails or session read and its closed facts (capture/marriott.ts `responseFacts`), from
 * the rule's declared fields only: http.status, response.json, identity.status (success/other/absent),
 * identity.member-class (absent/null/empty/number/string/other) and session.authenticated
 * (true/false/absent/other). */
export async function marriottAccountRead(calls: AccountCalls, document: string, rule: keyof typeof marriottAccountRules): Promise<{facts: Fact[]; complete: boolean}> {
    const {url, headers} = marriottAccountRules[rule];
    const record = await calls.send({document, rule, url, method: 'GET', ...Object.keys(headers).length ? {headers: {...headers}} : {}});
    const facts: Fact[] = [{id: 'http.status', value: record.status}, {id: 'response.json', value: String(json(record.mime))}, {id: 'response.mime', value: json(record.mime) ? 'json' : 'other'}];
    const {observer} = record, salt = newSalt();
    if (!json(record.mime)) return {facts, complete: record.complete && !record.truncated};
    if (rule === 'marriott.identity') {
        const kinds = await calls.classify({observer, record: record.record, fields: ['status-kind', 'member-kind']});
        // The legacy check was case-insensitive; a digest compares exact spellings only.
        const status = kindOf(kinds, 'status-kind'), digest = status === 'string' ? await calls.digest({observer, record: record.record, field: 'status', salt, require: {minLength: 1, maxLength: 64, charset: 'printable'}}) : null;
        facts.push({id: 'identity.status', value: status === 'absent' ? 'absent' : digest?.digest && ['SUCCESS', 'success', 'Success'].some(v => digestOf(salt, v) === digest.digest) ? 'success' : 'other'});
        // A string member counts only when it is at most 64 printable characters, as before; its value is never read.
        const member = kindOf(kinds, 'member-kind');
        const valid = member === 'string' && (await calls.digest({observer, record: record.record, field: 'member', salt, require: {minLength: 1, maxLength: 64, charset: 'printable'}})).shape === 'valid';
        facts.push({id: 'identity.member-class', value: member === 'absent' || member === 'null' || member === 'number' ? member : member === 'string-empty' ? 'empty' : valid ? 'string' : 'other'});
    } else {
        const authenticated = kindOf(await calls.classify({observer, record: record.record, fields: ['authenticated']}), 'authenticated');
        facts.push({id: 'session.authenticated', value: authenticated === 'true' || authenticated === 'false' || authenticated === 'absent' ? authenticated : 'other'});
    }
    return {facts, complete: record.complete && !record.truncated};
}

const userDetailsPath = '/mi/phoenix-account-auth/v2/userDetails';
/** The HTTP status of the site's latest account-auth answer other than a userDetails read: the sign-in
 * response itself (evidence only). */
export const marriottSignInStatus = (records: readonly NetworkRecord[]): number | undefined => records.filter(record => record.path !== userDetailsPath).at(-1)?.status;

/** The account-auth observer's closed facts (capture/marriott-login.ts vocabulary) from status-only
 * records: per path class its count, method, outcome, HTTP class and MIME class. Request bodies are
 * never captured on this build, so `identifier` and `password` read `unknown`; records are complete
 * responses only, so `pending` reads `no`. */
export function marriottObserverFacts(records: readonly NetworkRecord[], active: boolean): Fact[] {
    type Kind = 'userdetails' | 'other-auth' | 'unknown';
    const kindOf = (path: string): Kind => path === userDetailsPath ? 'userdetails' : /^\/mi\/phoenix-account-auth(?:\/[A-Za-z0-9._-]+)+\/?$/.test(path) ? 'other-auth' : 'unknown';
    const http = (s: number) => s === 401 || s === 403 || s === 429 ? String(s) : s >= 200 && s < 300 ? '2xx' : s >= 300 && s < 400 ? '3xx' : s >= 400 && s < 500 ? '4xx' : s >= 500 && s < 600 ? '5xx' : 'other';
    const mime = (m: string, chars: number) => !m && !chars ? 'empty' : json(m) ? 'json' : /^text\/html\b/i.test(m) ? 'html' : /^text\//i.test(m) ? 'text' : 'other';
    const facts: Fact[] = [];
    const latest = records.at(-1);
    facts.push({id: 'login.path-class', value: !latest ? 'none' : kindOf(latest.path) === 'userdetails' ? 'userdetails' : kindOf(latest.path) === 'other-auth' ? 'other-account-auth' : 'unknown'});
    for (const kind of ['userdetails', 'other-auth', 'unknown'] as const) {
        const own = records.filter(record => kindOf(record.path) === kind), last = own.at(-1);
        facts.push({id: `login.${kind}-count`, value: own.length === 0 ? 'none' : own.length === 1 ? 'one' : 'many'},
            {id: `login.${kind}-method`, value: !last ? 'none' : last.method === 'GET' ? 'get' : last.method === 'POST' ? 'post' : 'other'},
            {id: `login.${kind}-transport`, value: last ? 'unknown' : 'none'},
            {id: `login.${kind}-outcome`, value: last ? 'response' : 'none'},
            {id: `login.${kind}-http`, value: last ? http(last.status) : 'none'},
            {id: `login.${kind}-mime`, value: last ? mime(last.mime, last.bodyChars) : 'none'});
    }
    facts.push({id: 'login.userdetails-response-status', value: records.some(record => kindOf(record.path) === 'userdetails') ? 'unknown' : 'none'},
        {id: 'login.identifier', value: 'unknown'}, {id: 'login.password', value: 'unknown'}, {id: 'login.public-key', value: 'unknown'}, {id: 'login.preprocessing', value: 'unknown'},
        {id: 'login.endpoint-known', value: 'no'}, {id: 'login.window', value: active ? 'intact' : 'observation-lost'}, {id: 'login.pending', value: 'no'});
    return facts;
}
