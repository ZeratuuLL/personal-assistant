import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {budgetStages, errorCodes, handleKinds, pageChecks, refusalDiagnostic, submissionStages, type Method} from '../../../browser-extension/src/hotel/connector/contract.js';
import {authorities, endpoints, factValues, probeFacts, registeredFactIds, routeClasses, sdkOperations, structuredAttributes} from '../../../browser-extension/src/hotel/connector/security-registry.js';
import {urlComparisonRecipes, urlNavigationRecipes, urlObserveSources, urlRefusalClasses, urlTransformRecipes} from '../../../browser-extension/src/hotel/connector/url-policy.js';
import {profilesRoot} from '../session.js';
import {currentPage} from './page-budget.js';
import type {OperationClient} from './operation.js';

/** `--debug`: public website params/results, with sensitive calls kept value-free.
 * All records (including stage events and stderr) pass through the same redactor.
 * Disabled (the default), every hook is a no-op; recording never changes an outcome. */

const keyName = /^[A-Za-z0-9_.-]{1,40}$/;
const maxKeys = 16;
const set = (...lists: readonly (readonly string[])[]) => new Set(lists.flat());
const names = (value: object) => Object.keys(value);
/** Keys whose string value is logged when it is a member of the key's closed set. */
const enums: Record<string, Set<string>> = {
    route: set(names(routeClasses)),
    ready: set(['loading', 'interactive', 'complete', 'unavailable']),
    pageDisposition: set(['unregistered']),
    effect: set(['performed', 'not-performed']),
    effects: set(['none', 'known', 'unknown']),
    relation: set(['equal', 'equivalent', 'different']),
    catalog: set(['visible', 'dismissed', 'ambiguous']),
    limit: set(['nodes', 'rows', 'bytes', 'time', 'buffer']),
    state: set(['queued', 'active', 'cancelling', 'settling', 'closed', 'present', 'absent', 'visible', 'enabled']),
    cleanup: set(['complete', 'pending', 'unconfirmed']),
    ended: set(['completed', 'closed']),
    mechanical: set(['submitted', 'not-submitted', 'unknown']),
    stage: set(submissionStages),
    recipe: set(names(urlTransformRecipes), names(urlComparisonRecipes), names(urlNavigationRecipes)),
    endpoint: set(names(endpoints), ['hilton.login-observer', 'marriott.login-observer']),
    authority: set(names(authorities)),
    operation: set(names(sdkOperations)),
    source: set(names(urlObserveSources), ['current-document']),
    purpose: set(['search', 'authentication', 'ihg-anchor', 'sign-in']),
    provider: set(['hilton', 'ihg', 'marriott']),
    structured: set(names(structuredAttributes)),
    block: set(['start', 'center', 'end']),
    continuation: set(['ihg.destinations-catalog']),
    refusalClass: set(urlRefusalClasses),
    pageCheck: set(pageChecks),
    routeBefore: set(['none'], names(routeClasses)),
    routeAfter: set(['none'], names(routeClasses)),
    budgetStage: set(budgetStages),
};
/** Keys whose integer value is a count, bound or duration (never a price or identifier). */
const counts = new Set(['visitedNodes', 'keysAddedCount', 'keysRemovedCount', 'durationMs', 'admissionMs', 'maxNodes', 'maxRows', 'maxBytes', 'maxBodyBytes', 'pollMs', 'waitMs',
    'budgetPublicKiB', 'budgetPrivateKiB', 'budgetCaptureKiB', 'budgetRequestKiB', 'budgetLimitKiB']);
/** Nested objects the extractor descends into (each again allowlist-only). */
const nested = new Set(['observation', 'before', 'after', 'channel', 'observe']);
/** Array element enums (closed sets) logged as members. */
const listEnums: Record<string, Set<string>> = {facts: set(probeFacts), fields: set(['text', 'attributes', 'node', 'echo']), keysAdded: new Set(), keysRemoved: new Set()};
const factIds = set(registeredFactIds), factValueSet = set(factValues as readonly string[]);
const attributeNames = set(['role', 'aria-label', 'aria-expanded', 'aria-disabled', 'data-testid', 'data-marsha', 'href', 'readonly', 'checked']);

type Shape = Record<string, unknown>;
const isHandle = (value: unknown): value is {kind: string; id: unknown} => !!value && typeof value === 'object' && (handleKinds as readonly string[]).includes((value as {kind?: unknown}).kind as string) && typeof (value as {id?: unknown}).id === 'string';
const sortedNames = (list: Iterable<string>): string[] => [...new Set([...list].filter(name => keyName.test(name)))].sort().slice(0, maxKeys);

interface Run {start: number; file: string; stderr: boolean; handles: Map<string, number>; privateHandles: Set<string>; paymentHandles: Set<string>; calls: number}
let run: Run | undefined;

const handleLabel = (value: {kind: string; id: unknown}): string => {
    const handles = run?.handles;
    if (!handles) return value.kind;
    const key = value.kind + ':' + String(value.id);
    let n = handles.get(key);
    if (n === undefined) handles.set(key, n = handles.size + 1);
    return `${value.kind}#${n}`;
};
/** A fact as `id=value`: a registered id with a closed value, or an integer as its status class. */
function factLabel(fact: unknown): string | undefined {
    if (!fact || typeof fact !== 'object') return undefined;
    const {id, value} = fact as {id?: unknown; value?: unknown};
    if (typeof id !== 'string' || !factIds.has(id)) return undefined;
    if (typeof value === 'string' && factValueSet.has(value)) return `${id}=${value}`;
    if (typeof value === 'boolean') return `${id}=${value}`;
    if (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 599) return `${id}=${Math.floor((value as number) / 100)}xx`;
    return id;
}
/** Query key NAMES (validated, sorted, capped) and fragment presence of an href; never a value. */
function hrefShape(href: unknown): Shape {
    if (typeof href !== 'string') return {};
    try {
        const url = new URL(href);
        const keys = [...url.searchParams.keys()];
        return {hrefKeys: sortedNames(keys), hrefKeyCount: keys.length, hrefFragment: url.hash.length > 1};
    } catch { return {hrefParsed: false}; }
}
function arrayShape(key: string, list: unknown[]): unknown {
    if (key === 'facts' && list.some(item => item && typeof item === 'object')) return list.map(factLabel).filter(Boolean).slice(0, 64);
    if (listEnums[key]) return key.startsWith('keys') ? sortedNames(list.filter((v): v is string => typeof v === 'string')) : list.filter((v): v is string => typeof v === 'string' && listEnums[key]!.has(v));
    if (key === 'rows') {
        const rows = list.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object');
        const attrs = rows.flatMap(row => Array.isArray(row.attributes) ? row.attributes.map(a => a && typeof a === 'object' ? (a as {name?: unknown}).name : undefined) : []);
        const structured = rows.map(row => row.structured && typeof row.structured === 'object' ? (row.structured as {id?: unknown}).id : undefined);
        return {count: list.length, text: rows.filter(row => typeof row.text === 'string' && row.text.length > 0).length, node: rows.filter(row => isHandle(row.node)).length,
            echo: rows.filter(row => row.echo !== undefined).length, attributes: sortedNames(attrs.filter((n): n is string => typeof n === 'string' && attributeNames.has(n))),
            structured: sortedNames(structured.filter((n): n is string => typeof n === 'string' && enums.structured!.has(n)))};
    }
    if (key === 'public' && list.some(item => item && typeof item === 'object' && 'key' in item)) {
        const keys = list.map(item => item && typeof item === 'object' ? (item as {key?: unknown}).key : undefined).filter((k): k is string => typeof k === 'string');
        return {count: list.length, keys: sortedNames(keys)};
    }
    if (key === 'identities') {
        const shapes: Record<string, number> = {};
        for (const item of list) { const s = item && typeof item === 'object' ? (item as {shape?: unknown}).shape : undefined; if (s === 'absent' || s === 'invalid' || s === 'valid' || s === 'conflict') shapes[s] = (shapes[s] ?? 0) + 1; }
        return {count: list.length, ...shapes};
    }
    if (list.length && list.every(isHandle)) return list.slice(0, maxKeys).map(handleLabel);
    return list.length;
}
/** The value-free shape of a params or result object. Allowlist only: see the tables above. */
function valueFreeShape(value: unknown, depth = 0): Shape | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 3) return undefined;
    const out: Shape = {}, present: string[] = [];
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        if (!keyName.test(key)) continue;
        present.push(key);
        if (key === 'href') { Object.assign(out, hrefShape(item)); continue; }
        if (typeof item === 'boolean') out[key] = item;
        else if (typeof item === 'string') { if (enums[key]?.has(item)) out[key] = item; }
        else if (typeof item === 'number') { if (counts.has(key) && Number.isSafeInteger(item)) out[key] = item; }
        else if (isHandle(item)) out[key] = handleLabel(item);
        else if (Array.isArray(item)) out[key] = arrayShape(key, item);
        else if (item && typeof item === 'object' && nested.has(key)) out[key] = valueFreeShape(item, depth + 1);
    }
    if (depth === 0) out.fields = sortedNames(present);
    return out;
}
/** The value-free outcome of a failure: its closed code and, revalidated, the refusal facts. */
export function failureShape(error: unknown): Shape {
    const code = error && typeof error === 'object' ? (error as {code?: unknown}).code : undefined;
    const closed = typeof code === 'string' && (errorCodes as readonly string[]).includes(code) ? code : 'other';
    const diagnostic = refusalDiagnostic(code, error && typeof error === 'object' ? (error as {diagnostic?: unknown}).diagnostic : undefined);
    return {outcome: 'error', code: closed, ...diagnostic ? {refusal: valueFreeShape(diagnostic, 1)} : {}};
}

const redacted = '[redacted]', truncated = '[truncated]';
const maxRecordBytes = 32768;
const normalizedKey = (key: string): string => key.replace(/[^a-z0-9]/gi, '').toLowerCase();
// Exact normalized names: public fields such as `cards`, `authority`, `address`,
// `destinationAddress.destination`, `useRewardsPoints` and `profile.name` are not secrets.
const alwaysSecretKeys = new Set(['password', 'passwd', 'passcode', 'currentpassword', 'newpassword', 'confirmpassword', 'passwordconfirmation',
    'cookie', 'cookies', 'setcookie', 'authorization', 'proxyauthorization', 'session', 'sessionid', 'token', 'accesstoken', 'refreshtoken', 'sessiontoken', 'idtoken', 'authtoken',
    'oldpassword', 'userpassword', 'loginpassword', 'xsession', 'xsessionid', 'xsessiontoken', 'xaccesstoken', 'xrefreshtoken', 'xcsrftoken', 'csrftoken', 'xsrftoken', 'xxsrftoken', 'xauthtoken', 'apikey', 'xapikey', 'clientsecret', 'secret', 'digest', 'salt', 'proof', 'ticket',
    'credential', 'credentials', 'cardnumber', 'creditcardnumber', 'paymentcardnumber', 'paymentcard', 'ccnumber', 'cccsc', 'pan', 'cvv', 'cvc']);
const personalKeys = new Set(['membernumber', 'membershipnumber', 'memberid', 'membershipid', 'hhonorsnumber', 'email', 'emailaddress',
    'name', 'firstname', 'lastname', 'fullname', 'displayname', 'givenname', 'familyname', 'phone', 'phonenumber', 'telephone',
    'address', 'streetaddress', 'addressline1', 'addressline2', 'addressline3', 'street1', 'street2', 'street3', 'pointsbalance', 'pointbalance']);
const paymentKeys = new Set(['expiry', 'expiration', 'expirydate', 'expirationdate', 'expirymonth', 'expiryyear', 'expirationmonth', 'expirationyear', 'expmonth', 'expyear',
    'ccexp', 'ccexpmonth', 'ccexpyear', 'ccname', 'cardholdername', 'nameoncard']);
const keyParts = (key: string): string[] => key.split('.').map(normalizedKey);
const finalKey = (key: string): string => keyParts(key).at(-1)!;
const alwaysSecretKey = (key: string): boolean => {
    const parts = keyParts(key);
    return alwaysSecretKeys.has(normalizedKey(key)) || alwaysSecretKeys.has(parts.at(-1)!) || parts.some(part => part === 'credential' || part === 'credentials');
};
const personalKey = (key: string): boolean => personalKeys.has(normalizedKey(key)) || personalKeys.has(finalKey(key));
const paymentKey = (key: string): boolean => paymentKeys.has(normalizedKey(key)) || paymentKeys.has(finalKey(key));
const accountPart = /^(?:account|authentication|auth-proof|guest|identity|login|member|profile|session|session-plain|signin|sign-in|sign-in-entry|uid|user|userdetails|consumer|gigya|observer|login-observer)$/i;
const paymentPart = /^(?:billing|card|checkout|credit-card|creditcard|payment)$/i;
const passwordSelector = /(?:^|[\s_.#"'\[\]=-])(?:(?:current|new|old|user|login)[_-]?)?(?:password|passwd|passcode)(?:$|[\s_.#"'\]\-])/i;
const paymentSelector = /(?:^|[\s_.#"'\[\]=-])(?:credit.?card|card.?number|cardholder.?name|name.?on.?card|cvv|cvc|expiry|expiration|billing|cc-(?:number|exp|exp-month|exp-year|csc|name))(?:$|[\s_.#"'\]\-])/i;
const handleKey = (value: {kind: string; id: unknown}): string => value.kind + ':' + String(value.id);
const contextNames = new Set(['route', 'endpoint', 'operation', 'authority', 'recipe', 'purpose']);
interface RedactionScope {personal: boolean; payment: boolean; paymentValues: boolean}
const publicScope: RedactionScope = {personal: false, payment: false, paymentValues: false};
const authPage = (page: unknown): boolean => typeof page === 'string' && ['initial-proof', 'final-proof', 'post-submit', 'post-human', 'human-preparation', 'credential-preparation'].includes(page);
const contextPart = (value: string, pattern: RegExp): boolean => value.split(/[.:/]/).some(part => pattern.test(part));
const sensitivePath = (value: unknown, scope: RedactionScope): boolean => Array.isArray(value) && value.some(part => typeof part === 'string' &&
    (alwaysSecretKey(part) || scope.personal && personalKey(part) || scope.payment && paymentKey(part)));

function accountContext(value: unknown): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const object = value as Shape;
    if (authPage(object.page)) return true;
    for (const [key, item] of Object.entries(object)) {
        if (contextNames.has(key) && typeof item === 'string' && (item === 'hilton.home' || item === 'ihg.home' || contextPart(item, accountPart))) return true;
        if (key === 'href' && typeof item === 'string' && /\/(?:my-account|myaccount|sign-in\.mi)(?:[/?#]|$)/i.test(item)) return true;
        if (['document', 'node', 'root', 'tab', 'observer'].includes(key) && isHandle(item) && run?.privateHandles.has(handleKey(item))) return true;
        if (key === 'selectors' && Array.isArray(item) && item.some(selector => typeof selector === 'string' && passwordSelector.test(selector))) return true;
        if (key === 'observe' && accountContext(item)) return true;
    }
    return object.type === 'password' || ['name', 'id', 'autocomplete'].some(key => typeof object[key] === 'string' && passwordSelector.test(object[key] as string));
}
function paymentContext(value: unknown): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const object = value as Shape;
    for (const [key, item] of Object.entries(object)) {
        if (key === 'route' && typeof item === 'string' && contextPart(item, paymentPart)) return true;
        if (['document', 'node', 'root', 'tab'].includes(key) && isHandle(item) && run?.paymentHandles.has(handleKey(item))) return true;
        if (['selectors', 'fields'].includes(key) && Array.isArray(item) && item.some(selector => typeof selector === 'string' && paymentSelector.test(selector))) return true;
        if (['name', 'id', 'autocomplete'].includes(key) && typeof item === 'string' && paymentSelector.test(item)) return true;
        if (key === 'attributes' && Array.isArray(item) && item.some(attribute => attribute && typeof attribute === 'object' &&
            ['name', 'id', 'autocomplete'].includes((attribute as Shape).name as string) && typeof (attribute as Shape).value === 'string' && paymentSelector.test((attribute as Shape).value as string))) return true;
    }
    return false;
}
function selectedPaymentValues(value: unknown): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const selectors = (value as Shape).selectors;
    return Array.isArray(selectors) && selectors.some(selector => typeof selector === 'string' && paymentSelector.test(selector));
}
const scopeFor = (value: unknown, base: RedactionScope = publicScope): RedactionScope => ({
    personal: base.personal || accountContext(value), payment: base.payment || paymentContext(value), paymentValues: base.paymentValues || selectedPaymentValues(value),
});
const activeScope = (): RedactionScope => ({personal: authPage(currentPage()?.kind), payment: false, paymentValues: false});
const sensitiveLabel = (label: string, scope: RedactionScope): boolean => {
    const words = label.trim().split(/[ \t]+/);
    return words.some((_word, index) => {
        const key = words.slice(index).join('');
        return alwaysSecretKey(key) || scope.personal && personalKey(key) || scope.payment && paymentKey(key);
    });
};

/** Redact labelled values through the same tight key predicates as objects, tuples and URLs. */
function redactLabels(value: string, scope: RedactionScope): string {
    const label = /\b([A-Za-z][A-Za-z0-9_.-]*(?:[ \t]+[A-Za-z][A-Za-z0-9_.-]*){0,2})\s*[:=]\s*/g;
    let safe = '', offset = 0, match: RegExpExecArray | null;
    while ((match = label.exec(value))) {
        const key = match[1]!;
        if (!sensitiveLabel(key, scope)) continue;
        let end = value.length;
        for (const stop of ['\n', '\r', '<']) { const found = value.indexOf(stop, label.lastIndex); if (found >= 0) end = Math.min(end, found); }
        safe += value.slice(offset, match.index) + key + '=' + redacted;
        offset = end; label.lastIndex = end;
    }
    return safe + value.slice(offset);
}

/** Strings retain public personal data; account and payment scopes add their field policy. */
function redactString(value: string, depth: number, scope: RedactionScope): string {
    if (depth >= 32) return truncated;
    // Bodies are sometimes JSON encoded in a string. Walk their fields before applying
    // text patterns, so short passwords/member numbers cannot hide behind encoding.
    const trimmed = value.trim();
    if (/^%(?:7b|5b|22)/i.test(trimmed)) {
        try { return encodeURIComponent(JSON.stringify(redact(JSON.parse(decodeURIComponent(trimmed)), depth + 1, new Set(), false, scope))); } catch { /* not an encoded JSON body */ }
    }
    if (/^[\[{"]/.test(trimmed)) {
        try { return JSON.stringify(redact(JSON.parse(trimmed), depth + 1, new Set(), false, scope)); } catch { /* ordinary page text */ }
    }
    // Relative hrefs/query references need the same decoded-key policy as full URLs.
    if (/^(?:\.{0,2}\/|[?#])[^\s<>"']*$/.test(trimmed) || /^[^\s<>"']+\?[^\s<>"']*$/.test(trimmed)) return redactUrl(trimmed, depth + 1, scope);
    let safe = '', offset = 0;
    for (const match of value.matchAll(/(?:https?:)?\/\/[^\s<>"']+/gi)) {
        safe += redactText(value.slice(offset, match.index), scope) + redactUrl(match[0], depth + 1, scope);
        offset = match.index + match[0].length;
    }
    return safe + redactText(value.slice(offset), scope);
}
function redactText(value: string, scope: RedactionScope): string {
    let safe = redactLabels(value, scope)
        .replace(/\bBearer\s+[^\s,;"'<>]+/gi, redacted)
        .replace(/\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, redacted)
        .replace(/(?<![A-Fa-f0-9])[A-Fa-f0-9]{32,}(?![A-Fa-f0-9])/g, redacted)
        .replace(/(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{32,}={1,2}(?![A-Za-z0-9+/_=-])/g, redacted)
        .replace(/(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g, redacted);
    if (scope.personal) safe = safe
        .replace(/\b[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, redacted);
    return safe;
}
function redactUrl(value: string, depth: number, scope: RedactionScope): string {
    try {
        const relative = !/^(?:https?:)?\/\//i.test(value);
        const url = new URL(value.startsWith('//') ? 'https:' + value : value, 'https://debug.invalid');
        if (redactText(url.hostname, scope) !== url.hostname) return redacted;
        url.username = ''; url.password = '';
        const search = new URLSearchParams();
        for (const [key, item] of url.searchParams) search.append(redactText(key, scope), alwaysSecretKey(key) || scope.personal && personalKey(key) || scope.payment && paymentKey(key) ? redacted : redactString(item, depth, scope));
        url.search = search.toString();
        // Fragments can carry the same credentials as query strings.
        if (url.hash) {
            const fragment = decodeURIComponent(url.hash.slice(1));
            if (fragment.includes('=')) {
                const parts = new URLSearchParams(fragment), safe = new URLSearchParams();
                for (const [key, item] of parts) safe.append(redactText(key, scope), alwaysSecretKey(key) || scope.personal && personalKey(key) || scope.payment && paymentKey(key) ? redacted : redactString(item, depth, scope));
                url.hash = safe.toString();
            } else url.hash = redactText(fragment, scope);
        }
        // Encoded tokens in path segments are values too; keep public paths readable.
        url.pathname = url.pathname.split('/').map(part => {
            const safe = redactText(decodeURIComponent(part), scope);
            return safe === decodeURIComponent(part) ? part : encodeURIComponent(safe);
        }).join('/');
        if (relative) {
            const pathname = value.split(/[?#]/, 1)[0]!;
            const safePath = pathname.split('/').map(part => {
                const decoded = decodeURIComponent(part), safe = redactText(decoded, scope);
                return safe === decoded ? part : encodeURIComponent(safe);
            }).join('/');
            return safePath + url.search + url.hash;
        }
        return value.startsWith('//') ? url.href.slice(6) : url.href;
    } catch { return redacted; } // A malformed URL must not leak its userinfo.
}
function redact(value: unknown, depth = 0, seen = new Set<object>(), headers = false, scope: RedactionScope = publicScope): unknown {
    if (depth >= 32) return truncated;
    if (typeof value === 'string') return redactString(value, depth, scope);
    if (typeof value === 'number' || typeof value === 'bigint') {
        const text = String(value), safe = redactText(text, scope);
        return safe === text && typeof value === 'number' ? value : safe;
    }
    if (value === null || value === undefined || typeof value === 'boolean') return value;
    if (typeof value !== 'object') return '[unsupported]';
    if (isHandle(value)) return handleLabel(value);
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    try {
        if (Array.isArray(value)) {
            // Headers may be represented as [name, value] tuples.
            if (headers && value.length === 2 && typeof value[0] === 'string' && alwaysSecretKey(value[0])) return [redactText(value[0], scope), redacted];
            return value.map(item => redact(item, depth + 1, seen, headers, scope));
        }
        const object = value as Shape;
        const local = scopeFor(object, scope);
        const namedSecret = ['name', 'key', 'id'].some(key => typeof object[key] === 'string' && (alwaysSecretKey(object[key] as string) || local.personal && personalKey(object[key] as string) || local.payment && paymentKey(object[key] as string)));
        const pathSecret = sensitivePath(object.path, local) || sensitivePath(object.responsePath, local);
        const attributes = Array.isArray(object.attributes) ? object.attributes : [];
        const privateInput = object.type === 'password' || ['name', 'id', 'autocomplete'].some(key => typeof object[key] === 'string' && passwordSelector.test(object[key] as string)) ||
            attributes.some(item => item && typeof item === 'object' && ['type', 'name', 'id', 'autocomplete'].includes((item as Shape).name as string) &&
                typeof (item as Shape).value === 'string' && passwordSelector.test((item as Shape).value as string));
        const paymentInput = local.payment && (local.paymentValues || ['node', 'root'].some(key => isHandle(object[key]) && run?.paymentHandles.has(handleKey(object[key] as {kind: string; id: unknown}))) ||
            ['name', 'id', 'autocomplete'].some(key => typeof object[key] === 'string' && paymentSelector.test(object[key] as string)) ||
            attributes.some(item => item && typeof item === 'object' && ['name', 'id', 'autocomplete'].includes((item as Shape).name as string) &&
                typeof (item as Shape).value === 'string' && paymentSelector.test((item as Shape).value as string)));
        const output: Shape = {};
        for (const [key, item] of Object.entries(object)) {
            const safeKey = redactText(key, local);
            // Path/value cells, name/value headers and password-input rows require
            // context: their generic `value`/`text` keys alone say nothing private.
            output[safeKey] = alwaysSecretKey(key) || local.personal && personalKey(key) || local.payment && paymentKey(key) ||
                ((namedSecret || pathSecret || privateInput || paymentInput) && ['value', 'text', 'content', 'attributes', 'echo'].includes(key))
                ? redacted : redact(item, depth + 1, seen, /headers/i.test(key), local);
        }
        return output;
    } finally { seen.delete(value); }
}
function shapeOnly(method: Method, params: unknown): boolean {
    const page = currentPage();
    return /^(?:credentials|private|operation)\./.test(method) || method === 'human.wait' || accountContext(params) ||
        !!page && authPage(page.kind);
}
function rememberContext(value: unknown, privateCall: boolean, scope: RedactionScope): void {
    if (!run || !value || typeof value !== 'object') return;
    const object = value as Shape;
    // A document is private when its actual route or page is private. An account SDK read
    // on a results page does not taint that whole document's later public reads. A page outside
    // every route (any-page channel: route null) is classified by its href, e.g. Marriott's
    // /loyalty/myAccount/default.mi.
    if (typeof object.route === 'string' || typeof object.href === 'string') {
        for (const item of [object.document, object.tab]) if (isHandle(item)) {
            if (accountContext({route: object.route, href: object.href})) run.privateHandles.add(handleKey(item));
            else run.privateHandles.delete(handleKey(item));
            if (paymentContext({route: object.route})) run.paymentHandles.add(handleKey(item));
            else run.paymentHandles.delete(handleKey(item));
        }
    }
    if (Array.isArray(object.rows)) for (const row of object.rows) {
        const node = row && typeof row === 'object' ? (row as Shape).node : undefined;
        if (isHandle(node) && (privateCall || accountContext(row) || passwordSelector.test(JSON.stringify((row as Shape).attributes ?? [])))) run.privateHandles.add(handleKey(node));
        if (isHandle(node) && (scope.paymentValues || paymentContext(row))) run.paymentHandles.add(handleKey(node));
    }
    if (privateCall) for (const key of ['observer', 'result']) if (isHandle(object[key])) run.privateHandles.add(handleKey(object[key] as {kind: string; id: unknown}));
}

export const debugEnabled = (): boolean => run !== undefined;
const now = (): number => run ? Math.round(performance.now() - run.start) : 0;
/** Oversized records keep metadata and the longest sanitized JSON preview that fits.
 * Count UTF-8 bytes including the newline; never split JSON or a Unicode character. */
function boundedRecord(record: Shape): {record: Shape; json: string} {
    const safe = redact(record, 0, new Set(), false, scopeFor(record, activeScope())) as Shape, json = JSON.stringify(safe);
    if (Buffer.byteLength(json) + 1 <= maxRecordBytes) return {record: safe, json};
    const metadata: Shape = {};
    for (const key of ['t', 'kind', 'seq', 'source', 'page', 'method', 'outcome', 'code', 'ms']) {
        const value = safe[key];
        if (typeof value === 'number' || typeof value === 'string' && value.length < 100) metadata[key] = value;
    }
    const prefix = (length: number) => json.slice(0, length > 0 && /[\uD800-\uDBFF]/.test(json[length - 1]!) ? length - 1 : length);
    const make = (length: number): Shape => ({...metadata, truncated, preview: prefix(length)});
    let low = 0, high = Math.min(json.length, maxRecordBytes);
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (Buffer.byteLength(JSON.stringify(make(middle))) + 1 <= maxRecordBytes) low = middle;
        else high = middle - 1;
    }
    const capped = make(low);
    return {record: capped, json: JSON.stringify(capped)};
}
function write(record: Shape): void {
    if (!run) return;
    try {
        const line = boundedRecord({t: now(), ...record});
        try { fs.appendFileSync(run.file, line.json + '\n', {mode: 0o600}); } catch { /* diagnostics only */ }
        if (run.stderr) try { process.stderr.write(humanLine(line.record) + '\n'); } catch { /* diagnostics only */ }
    } catch { /* malformed/unserializable diagnostics never change the operation */ }
}
const flat = (value: unknown, prefix = ''): string[] => {
    if (value === undefined || value === null) return [];
    if (Array.isArray(value)) return value.length ? [`${prefix}=${JSON.stringify(value)}`] : [];
    if (typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => flat(v, prefix ? `${prefix}.${k}` : k));
    return [`${prefix}=${String(value)}`];
};
/** The compact human view of the same redacted, capped record (stderr). */
function humanLine(record: Shape): string {
    const {t, kind, source, page, method, outcome, code, ms, timeoutMs, params, result, refusal, ...rest} = record;
    const head = `[debug +${t}ms]${source ? ' ' + source : ''}${page ? ' [' + page + ']' : ''} ${kind === 'call' ? method : kind}`;
    if (kind !== 'call' || rest.truncated) return `${head} ${flat(rest).join(' ')}`;
    const p = {...params as Shape}; delete p.fields;
    const r = {...result as Shape}; delete r.fields;
    return `${head}${timeoutMs !== undefined ? ' timeout=' + timeoutMs : ''} ${flat(p).join(' ')} -> ${outcome === 'ok' ? 'ok' : code} ${ms}ms ${flat(outcome === 'ok' ? r : refusal).join(' ')}`.replace(/\s+/g, ' ').trimEnd();
}

/** A connector call or stage transition outside any run is dropped. */
export function debugEvent(kind: string, record: Shape): void { if (run) write({kind, ...record}); }

/** The OperationClient that records every call it forwards; the identical client when disabled. */
export function debugClient(client: OperationClient, source: string): OperationClient {
    if (!run) return client;
    const record = async <T>(method: Method, params: unknown, options: {timeoutMs?: number} | undefined, deadline: number | undefined, work: () => Promise<T>): Promise<T> => {
        const active = run, started = performance.now(), seq = active ? ++active.calls : 0;
        let base: Shape | undefined, privateCall = true, callScope = publicScope;
        try {
            const page = currentPage();
            privateCall = shapeOnly(method, params);
            callScope = scopeFor(params, {personal: authPage(page?.kind), payment: false, paymentValues: false});
            base = {kind: 'call', seq, source, ...page ? {page: page.kind} : {}, method,
                params: privateCall ? valueFreeShape(params) : redact(params, 0, new Set(), false, callScope), ...options?.timeoutMs !== undefined ? {timeoutMs: options.timeoutMs} : {},
                ...deadline !== undefined ? {endInMs: Math.max(0, deadline - Date.now())} : {}};
        } catch { /* never prevent dispatch because of logging */ }
        try {
            const value = await work();
            try {
                if (active && run === active && base) {
                    privateCall ||= accountContext(value);
                    rememberContext(value, privateCall, callScope);
                    if (privateCall) base.params = valueFreeShape(params);
                    write({...base, ms: Math.round(performance.now() - started), outcome: 'ok', result: privateCall ? valueFreeShape(value) : redact(value, 0, new Set(), false, scopeFor(value, callScope))});
                }
            } catch { /* preserve the exact result, even when diagnostics fail */ }
            return value;
        } catch (error) {
            try { if (active && run === active && base) write({...base, ms: Math.round(performance.now() - started), ...failureShape(error)}); } catch { /* preserve the exact error */ }
            throw error;
        }
    };
    return {
        open: params => record('operation.open', params, {timeoutMs: params.admissionMs}, undefined, () => client.open(params)),
        call: (operation, method, params, options) => record(method, params, options, operation.deadline, () => client.call(operation, method, params, options)),
        cancel: operation => record('operation.cancel', {}, undefined, operation.deadline, () => client.cancel(operation)),
        finish: operation => record('operation.close', {}, undefined, operation.deadline, () => client.finish(operation)),
        close: () => client.close(),
    } as OperationClient;
}

/** `--debug-dir` default: `<repo parent>/pa-worktrees/run/debug` (or the sibling `run/debug` when
 * the repository is itself a worktree under `pa-worktrees`) when that `run` directory exists and
 * belongs to this user's home; else `runs/debug` beside the profile root. Never the OS temp dir. */
export function defaultDebugDir(): string {
    try {
        let dir = path.dirname(fileURLToPath(import.meta.url));
        while (!fs.existsSync(path.join(dir, 'package.json')) && path.dirname(dir) !== dir) dir = path.dirname(dir);
        const parent = path.dirname(dir), home = os.homedir() + path.sep;
        const candidates = [path.join(parent, 'pa-worktrees', 'run'), ...path.basename(parent) === 'pa-worktrees' ? [path.join(parent, 'run')] : []];
        for (const candidate of candidates) if (candidate.startsWith(home) && fs.statSync(candidate, {throwIfNoEntry: false})?.isDirectory()) return path.join(candidate, 'debug');
    } catch { /* fall through */ }
    return path.join(path.dirname(profilesRoot), 'runs', 'debug');
}
/** The directory, created private (0700). */
export function ensureDebugDir(dir: string): string {
    const resolved = path.resolve(dir);
    fs.mkdirSync(resolved, {recursive: true, mode: 0o700});
    return resolved;
}
/** UTC, filename-safe, millisecond resolution. */
export const runStamp = (date = new Date()): string => date.toISOString().replace(/[-:]/g, '').replace(/\.(\d{3})Z$/, '.$1Z');

/** Starts the run log. Returns its path. */
export function startDebug(options: {dir: string; sources: string[]; command: string; stderr?: boolean}): string {
    const sources = options.sources.filter(source => enums.provider!.has(source));
    const file = path.join(ensureDebugDir(options.dir), `${sources.length ? sources.join('+') : 'hotel'}-${runStamp()}.jsonl`);
    fs.writeFileSync(file, '', {mode: 0o600, flag: 'wx'});
    run = {start: performance.now(), file, stderr: options.stderr ?? true, handles: new Map(), privateHandles: new Set(), paymentHandles: new Set(), calls: 0};
    write({kind: 'run', event: 'start', command: /^[a-z ]{1,20}$/.test(options.command) ? options.command : 'other', sources});
    return file;
}
/** Ends the run: the stage records traced elsewhere are appended, then the end record. */
export function finishDebug(end: {code?: string; marriottSearch?: readonly Shape[]}): string | undefined {
    if (!run) return undefined;
    for (const record of end.marriottSearch ?? []) write({kind: 'marriott-trace', source: 'marriott', ...record});
    write({kind: 'run', event: 'end', calls: run.calls, ...end.code && /^[A-Z_]{1,48}$/.test(end.code) ? {code: end.code} : {}});
    const file = run.file;
    run = undefined;
    return file;
}
