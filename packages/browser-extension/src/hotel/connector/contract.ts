/** Dormant Hotels 1.0 wire contract. This module does not dispatch, inject, fetch,
 * pair, install or negotiate the current 0.3 runtime. N1/N3 implement these schemas.
 */
import * as s from './schema.js';
import {originHref, urlRefusalClasses, urlStay, urlComparisonRecipes, urlTransformRecipes, urlNavigationRecipes, urlObserveSources, urlPresentation} from './url-policy.js';
import {authorities, configurationContinuations, credentialRecipes, echoControls, endpoints, identityPaths, privatePairs, probeFacts, publicValueAllowed, registeredFactIds, structuredAttributes, routeAllowed, routeClasses, sdkOperations, factValues, wireOwnership, type AuthorityId, type EndpointId, type RouteClass, type SdkOperation} from './security-registry.js';
import {publicEvidenceValue, pathSchema, providerSchema, publicPathAllowed, structuralPathAllowed, publicSelector, type EndpointClass, type Projection} from './policy-schema.js';
import {readDocuments, readDocumentPolicies, type GraphOperation} from './graphql-registry.js';
import {validateReadDocument, graphResponsePathAllowed} from './graphql-policy.js';
/** Value-free last step a fixed credential submission reached (diagnostics only). */
export const submissionStages = ['budget', 'inspect', 'inspect-unknown-page', 'inspect-challenge', 'inspect-access-denied', 'inspect-changed', 'inspect-pending', 'inspect-deadline', 'inspect-tab', 'inspect-script', 'inspect-no-document', 'inspect-path', 'inspect-rows', 'inspect-result', 'observer', 'fill', 'readiness', 'submit', 'observe', 'done', 'error'] as const;
export type SubmissionStage = typeof submissionStages[number];
export const connectorProtocol = {major: 1, minor: 0} as const;
export const bounds = {
    commandBytes: 64 * 1024, outboundBytes: 4 * 1024 * 1024, operationBufferedBytes: 8 * 1024 * 1024,
    fetchDefaultBytes: 2 * 1024 * 1024, ihgOffersMaxBytes: 4 * 1024 * 1024,
    domDefaultNodes: 12000, domMaxNodes: 24000, domExportBytes: 512 * 1024,
    operationDefaultMs: 1800000, operationMaxMs: 3600000, humanWaitMs: 900000,
    ordinarySlots: 8, reservedCredentialSlots: 1, activeSequencesPerSite: 1,
    selectorLength: 1024, selectors: 16, documentRows: 1000, textLength: 8192,
    handlesPerOperation: 2048, privateResultsPerOperation: 64, observations: 64,
    admissionDefaultMs: 45000, admissionMaxMs: 120000, pollDefaultMs: 250, pollMinMs: 100,
    cleanupDefaultMs: 10000, cleanupMaxMs: 30000,
} as const;
export const errorCodes = ['invalid-input', 'invalid-result', 'update-required', 'unauthorized-origin', 'unauthorized-endpoint', 'unauthorized-action', 'unauthorized-projection', 'graphql-rejected', 'ownership-mismatch', 'epoch-unknown', 'stale-handle', 'document-changed', 'node-replaced', 'guard-failed', 'effect-unknown', 'cancelled', 'timeout', 'admission-timeout', 'rate-limited', 'access-denied', 'permission-required', 'network-error', 'redirect-refused', 'incomplete', 'oversized', 'buffer-exhausted', 'cleanup-unconfirmed', 'retained-resource-unresolved', 'pairing-required', 'pin-mismatch', 'receipt-invalid', 'internal-error'] as const;
export type ErrorCode = typeof errorCodes[number];
/** 2.7.1: optional, closed, value-free evidence a `document-changed` refusal may carry from
 * the worker's own failed URL equivalence check (executor.ts `rebase()`). It describes only
 * the rejected URL pair: never a URL, key name, value, handle or page text, and never
 * permission to continue. An absent field is unknown, never true or false. */
const channelRoute = s.text(64, 1, /^(?:none|[a-z][a-z0-9-]*\.[a-z0-9.-]+)$/), channelKeys = s.array(s.text(40, 1, /^[A-Za-z0-9_.-]{1,40}$/), 16);
/** Value-free channel facts of any rebase `document-changed` pair (url-policy `urlChannelFacts`):
 * origin/path sameness, the binding's and the new path's route names, fragment presence, and the
 * NAMES (never values) of added/removed query keys, with complete counts. */
export const refusalChannelSchema = s.object({originSame: s.boolean, pathSame: s.boolean, routeBefore: channelRoute, routeAfter: channelRoute, fragmentBefore: s.boolean, fragmentAfter: s.boolean,
    keysAdded: channelKeys, keysRemoved: channelKeys, keysAddedCount: s.integer(0, 128), keysRemovedCount: s.integer(0, 128)});
/** Which page-side or injection check raised a `document-changed` the worker did not decide itself:
 * a document-kernel href guard, missing/different page state, the stored binding href, a provider
 * readiness hook, or the executeScript reply (another Chrome document, or no result). */
export const pageChecks = ['href-guard', 'state-missing', 'state-document', 'stored-href', 'provider-ready', 'provider-after', 'inject-document', 'inject-result', 'ready-probe', 'href-probe', 'same-probe'] as const;
export type PageCheck = typeof pageChecks[number];
/** Which operation-budget check refused a `buffer-exhausted` command: the command record, an
 * executor reservation or retained private bytes, the session's capture-policy copy, the reply
 * delivery check, or the outbound frame/socket backlog check. */
export const budgetStages = ['command', 'private', 'capture', 'reply', 'outbound'] as const;
const kib = s.integer(0, 1024 * 1024);
/** Value-free byte counts of a `buffer-exhausted` refusal, in KiB rounded up: what the operation
 * holds (public records, private captures/reservations, capture policies), what this check asked
 * for, and the fixed limit. Never a value, path or handle. */
const budgetFields = {budgetStage: s.enumeration(budgetStages), budgetPublicKiB: kib, budgetPrivateKiB: kib, budgetCaptureKiB: kib, budgetRequestKiB: kib, budgetLimitKiB: kib};
const budgetKeys = Object.keys(budgetFields) as (keyof typeof budgetFields)[];
export const refusalDiagnosticSchema = s.object({refusalClass: s.optional(s.enumeration(urlRefusalClasses)), addedUnregisteredOnly: s.optional(s.boolean), registeredSame: s.optional(s.boolean), channel: s.optional(refusalChannelSchema), pageCheck: s.optional(s.enumeration(pageChecks)),
    budgetStage: s.optional(budgetFields.budgetStage), budgetPublicKiB: s.optional(kib), budgetPrivateKiB: s.optional(kib), budgetCaptureKiB: s.optional(kib), budgetRequestKiB: s.optional(kib), budgetLimitKiB: s.optional(kib)});
export type RefusalDiagnostic = s.Infer<typeof refusalDiagnosticSchema>;
const kibOf = (bytes: number) => Math.min(1024 * 1024, Math.max(0, Math.ceil(bytes / 1024)));
/** The budget diagnostic of a `buffer-exhausted` refusal (byte counts, rounded up to KiB). */
export function budgetDiagnostic(stage: typeof budgetStages[number], bytes: {publicBytes: number; privateBytes: number; captureBytes: number}, requestBytes: number, limitBytes: number = bounds.operationBufferedBytes): RefusalDiagnostic {
    return {budgetStage: stage, budgetPublicKiB: kibOf(bytes.publicBytes), budgetPrivateKiB: kibOf(bytes.privateBytes), budgetCaptureKiB: kibOf(bytes.captureBytes), budgetRequestKiB: kibOf(Number.isFinite(requestBytes) ? requestBytes : 0), budgetLimitKiB: kibOf(limitBytes)};
}
/** A fresh copy of a valid, non-empty diagnostic, else undefined: URL/page facts of a
 * `document-changed` code, or the complete budget counts of a `buffer-exhausted` code.
 * Revalidated wherever it is created, exported or received. `addedUnregisteredOnly` true
 * implies `registeredSame` true; a contradiction is not evidence. */
export function refusalDiagnostic(code: unknown, value: unknown): RefusalDiagnostic | undefined {
    if (code === 'buffer-exhausted') {
        if (!refusalDiagnosticSchema.check(value) || !Object.keys(value).every(key => (budgetKeys as string[]).includes(key)) || !budgetKeys.every(key => value[key] !== undefined)) return undefined;
        return Object.fromEntries(budgetKeys.map(key => [key, value[key]])) as RefusalDiagnostic;
    }
    if (code !== 'document-changed' || !refusalDiagnosticSchema.check(value)) return undefined;
    if (budgetKeys.some(key => value[key] !== undefined)) return undefined;
    if (value.addedUnregisteredOnly === true && value.registeredSame !== true) return undefined;
    const copy: RefusalDiagnostic = {...value.refusalClass !== undefined ? {refusalClass: value.refusalClass} : {},
        ...value.addedUnregisteredOnly !== undefined ? {addedUnregisteredOnly: value.addedUnregisteredOnly} : {}, ...value.registeredSame !== undefined ? {registeredSame: value.registeredSame} : {},
        ...value.channel !== undefined ? {channel: {...value.channel, keysAdded: [...value.channel.keysAdded], keysRemoved: [...value.channel.keysRemoved]}} : {},
        ...value.pageCheck !== undefined ? {pageCheck: value.pageCheck} : {}};
    return Object.keys(copy).length ? copy : undefined;
}
const diagnosedError = s.object({code: s.enumeration(['document-changed', 'buffer-exhausted']), diagnostic: refusalDiagnosticSchema});
export const errorSchema = s.union(s.object({code: s.enumeration(errorCodes)}),
    s.schema<s.Infer<typeof diagnosedError>>(v => diagnosedError.check(v) && refusalDiagnostic(v.code, v.diagnostic) !== undefined));
/** No exception message, URL, provider error body or dynamic diagnostic fields. */
export const ownerSchema = s.object({clientId: s.id, operationId: s.id, epoch: s.id});
export type OperationOwner = s.Infer<typeof ownerSchema>;
export const handleKinds = ['tab', 'document', 'node', 'private-url', 'private-result', 'observer', 'retained-resource', 'credential-ticket'] as const;
export type HandleKind = typeof handleKinds[number];
export const handleSchema = s.object({kind: s.enumeration(handleKinds), id: s.id});
export type Handle = s.Infer<typeof handleSchema>;
const handle = <const K extends HandleKind>(kind: K) => s.object({kind: s.literal(kind), id: s.id});
/** Internal ledger metadata is never accepted as a caller assertion. Opaque ids
 * require a lookup; reusing identical tab IDs, URLs or markup grants no identity. */
export interface HandleBinding {handle: Handle; owner: OperationOwner; provider: 'hilton' | 'ihg' | 'marriott'; tab?: string; document?: string; connected: boolean; quarantined: boolean}
export function ownsHandle(owner: OperationOwner, reference: Handle, binding: HandleBinding, document?: string): boolean {
    return ownerSchema.check(owner) && handleSchema.check(reference) && binding.owner.clientId === owner.clientId && binding.owner.operationId === owner.operationId && binding.owner.epoch === owner.epoch && binding.handle.kind === reference.kind && binding.handle.id === reference.id && binding.connected && !binding.quarantined && (document === undefined || binding.document === document);
}
const privateUrl = handle('private-url');
const tab = handle('tab'), document = handle('document'), node = handle('node'), privateResult = handle('private-result');
const keys = <T extends Record<string, unknown>>(v: T) => s.enumeration(Object.keys(v) as (keyof T & string)[]);
const route = keys(routeClasses), authority = keys(authorities), endpoint = keys(endpoints), sdk = keys(sdkOperations), echo = keys(echoControls);
const selector = publicSelector;
const guards = s.array(s.union(
    s.object({kind: s.literal('text-equals'), value: s.publicText(256, 1)}),
    s.object({kind: s.literal('attribute-equals'), name: s.enumeration(['role', 'aria-expanded', 'aria-disabled', 'data-testid', 'readonly', 'checked']), value: s.publicText(256)}),
    s.object({kind: s.literal('count-equals'), selector, value: s.integer(0, 32)}),
), 16);
const domLimits = {maxNodes: s.optional(s.integer(1, bounds.domMaxNodes)), maxBytes: s.optional(s.integer(1, bounds.domExportBytes)), maxRows: s.optional(s.integer(1, bounds.documentRows))};
const publicContext = s.optional(s.union(
    s.object({kind:s.literal('marriott-stay'),hotel:s.publicText(256,1),checkIn:s.text(10,10,/^\d{4}-\d\d-\d\d$/),checkOut:s.text(10,10,/^\d{4}-\d\d-\d\d$/),adults:s.integer(1,3)}),
    s.object({kind:s.literal('marriott-rate'),hotel:s.publicText(256,1),amount:s.schema<number>(v=>typeof v==='number' && Number.isFinite(v) && v>0 && v<=100000)}),
));
const scopedRead = {document, context: publicContext, root: s.optional(node), authority, selectors: s.array(selector, bounds.selectors, 1), ...domLimits};
const effect = {document, context: publicContext, node, authority, actionId: s.id, guards};
const observationRequest = {document, salt: s.digest};
const privateInput = s.object({pair: keys(privatePairs), result: privateResult, indices: s.array(s.integer(0, 23999), 8)});
const safeEvidenceText = (max: number) => s.schema<string>(v => typeof v === 'string' && publicEvidenceValue(v, max));
const safeCell = s.union(safeEvidenceText(bounds.textLength), s.number, s.boolean, s.literal(null));
const publicCell = s.object({path: pathSchema, responsePath: s.optional(pathSchema), value: safeCell});
const fact = s.object({id: s.enumeration(registeredFactIds), value: s.union(s.enumeration(factValues), s.integer(0, 599))});
const identity = s.object({id: keys(identityPaths), digest: s.nullable(s.digest), shape: s.enumeration(['absent', 'invalid', 'valid', 'conflict'])});
const evidence = {complete: s.boolean, limit: s.nullable(s.enumeration(['nodes', 'rows', 'bytes', 'time', 'buffer']))};
const empty = s.object({});
const ack = s.object({acknowledged: s.literal(true)});
const structure = s.object({path: s.array(s.union(s.text(96, 1, /^[A-Za-z_][A-Za-z_0-9-]*$/), s.integer(0, 23999)), 32), responsePath: s.optional(pathSchema), kind: s.enumeration(['absent', 'null', 'string', 'number', 'boolean', 'object', 'array', 'other', 'over-limit']), length: s.optional(s.integer(0, 24000))});
const observation = s.object({result: privateResult, capturedAt: s.timestamp, salt: s.digest, structure: s.array(structure, 24000), public: s.array(publicCell, 24000), identities: s.array(identity, 8), facts: s.array(fact, 64), ...evidence});
/** Any-page channel: a full https href without userinfo (the harness interprets it). Public URL
 * data of an owned tab on its provider origin; never a credential, cookie or page value. */
export const pageHref = s.schema<string>(v => {
    if (typeof v !== 'string' || !v || v.length > 8192 || /[\x00-\x20\x7f]/.test(v)) return false;
    try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password; } catch { return false; }
});
const urlResult = s.object({document, url: privateUrl, route: s.nullable(route), href: s.optional(pageHref), public: s.array(s.object({key: s.publicText(96, 1), value: s.schema<string>(v => typeof v === 'string' && publicEvidenceValue(v, 512))}), 128), ...evidence});
const domRow = s.object({node: s.optional(node), text: s.optional(s.publicText(bounds.textLength)), attributes: s.optional(s.array(s.object({name: s.enumeration(['role', 'aria-label', 'aria-expanded', 'aria-disabled', 'data-testid', 'data-marsha', 'href', 'readonly', 'checked']), value: safeEvidenceText(8192)}), 8)), echo: s.optional(s.object({id: echo, value: s.publicText(160), untouched: s.literal(true)})), structured: s.optional(s.object({id: keys(structuredAttributes), cells: s.array(publicCell, 16), facts: s.array(fact, 4)}))});
const domResult = s.bounded(s.object({document, rows: s.array(domRow, bounds.documentRows), visitedNodes: s.integer(0, bounds.domMaxNodes), ...evidence}), bounds.domExportBytes);
/** `href`: the owned tab's current URL, only while its top document is on the provider origin
 * (any path; route null when the path is unregistered). Absent off-origin. */
const tabStateShape = {tab, document: s.nullable(document), route: s.nullable(route), href: s.optional(pageHref), ready: s.enumeration(['loading', 'interactive', 'complete', 'unavailable']), owned: s.literal(true)};
const tabState = s.object(tabStateShape);
/** 2.10.1c (contract 4c): `tab.state`/`tab.wait` may add the closed location fact
 * `pageDisposition: 'unregistered'`, only with `document:null`, `route:null` and guarded
 * readiness `interactive` or `complete`. Every other combination is refused. */
const observedTabShape = s.object({...tabStateShape, pageDisposition: s.optional(s.literal('unregistered'))});
const observedTabState = s.schema<s.Infer<typeof observedTabShape>>(v => observedTabShape.check(v) && (v.pageDisposition === undefined || v.document === null && v.route === null && (v.ready === 'interactive' || v.ready === 'complete')));
const actionResult = s.object({actionId: s.id, effect: s.enumeration(['performed', 'not-performed']), document, observation: s.optional(s.object({before: domResult, after: domResult}))});
/** `dom.read` (hotels.dom.read.v1): a generic, bounded channel read. The caller (the harness) names
 * the CSS selector and the fields; the connector applies only channel invariants (owned document,
 * registered top-frame origin, secret-control blanking, bounds), never hotel knowledge. */
export const domReadFields = ['text', 'attributes', 'tag', 'count', 'node'] as const;
export const domReadBounds = {selectorLength: 512, attributeNames: 16, rows: 200, textPerRow: 2000, attributeValue: 2000} as const;
const domReadAttributeName = s.text(64, 1, /^[A-Za-z_:][A-Za-z0-9_:.-]*$/);
const domReadRow = s.object({tag: s.optional(s.text(64, 1, /^[a-z][a-z0-9-]*$/)), visible: s.optional(s.boolean), text: s.optional(s.cleanText(domReadBounds.textPerRow)),
    attributes: s.optional(s.array(s.object({name: domReadAttributeName, value: s.cleanText(domReadBounds.attributeValue)}), domReadBounds.attributeNames)), node: s.optional(node)});
const domReadResult = s.bounded(s.object({document, rows: s.array(domReadRow, domReadBounds.rows), total: s.integer(0, bounds.domMaxNodes), visitedNodes: s.integer(0, bounds.domMaxNodes), ...evidence}), bounds.domExportBytes);
/** `dom.scroll` / `dom.click` (hotels.dom.scroll.v1 / hotels.dom.click.v1): generic effects on a node a
 * `dom.read` of the same owned document returned (authority `dom.read`). Single-use `actionId`. The
 * connector applies channel invariants only (owned top-frame document of the provider origin, no
 * credential/payment region, no cross-origin form or link), never hotel knowledge. The click receipt
 * is mechanical: clicked, whether the tab still shows the same document and whether its URL changed. */
const domEffectResult = s.object({actionId: s.id, effect: s.enumeration(['performed', 'not-performed']), document});
const domClickResult = s.object({actionId: s.id, effect: s.enumeration(['performed', 'not-performed']), document, clicked: s.boolean, documentSame: s.boolean, urlChanged: s.boolean});
const operationState = s.object({state: s.enumeration(['queued', 'active', 'cancelling', 'settling', 'closed']), deadline: s.timestamp, creationStopped: s.boolean});
export const inputSchemas = {
    'operation.open': s.object({provider: providerSchema, purpose: s.enumeration(['search', 'authentication']), durationMs: s.optional(s.integer(1, bounds.operationMaxMs)), admissionMs: s.optional(s.integer(1, bounds.admissionMaxMs))}),
    'operation.resume': s.object({resumeProof: s.digest}),
    'operation.state': empty, 'operation.cancel': empty, 'operation.close': empty,
    // Without `route`: any https URL on the provider's registered origin (url-policy originHref).
    'tab.create': s.object({route: s.optional(route), href: s.cleanText(8192, 1), intentId: s.id}),
    'tab.navigate': s.object({tab, route: s.optional(route), href: s.cleanText(8192, 1), actionId: s.id}),
    'tab.state': s.object({tab, observeUnregistered: s.optional(s.literal(true))}),
    'tab.wait': s.object({tab, ready: s.enumeration(['interactive', 'complete']), pollMs: s.optional(s.integer(bounds.pollMinMs, 1000)), observeUnregistered: s.optional(s.literal(true))}),
    'tab.retain': s.object({tab, purpose: s.literal('ihg-anchor')}),
    'tab.adopt': s.object({resource: handle('retained-resource'), purpose: s.literal('ihg-anchor')}),
    'tab.close': s.object({tab}),
    'destination.observe': s.object({document}),
    'url.observe': s.union(s.object({document, source: s.literal('current-document')}), s.object({document, source: s.literal('ihg.redirect'), result: privateResult}), s.object({document, source: s.literal('marriott.rate-link'), node})),
    'url.transform': s.object({document, url: privateUrl, recipe: keys(urlTransformRecipes), input: urlStay}),
    'url.compare': s.object({document, url: privateUrl, recipe: keys(urlComparisonRecipes)}),
    'url.navigate': s.object({document, url: privateUrl, tab, recipe: keys(urlNavigationRecipes), actionId: s.id}),
    'document.probe': s.object({document, facts: s.array(s.enumeration(probeFacts), 16, 1), context: s.optional(urlStay), ...domLimits}),
    'dom.read': s.object({document, selector: s.cleanText(domReadBounds.selectorLength, 1), fields: s.array(s.enumeration(domReadFields), domReadFields.length, 1),
        attributeNames: s.optional(s.array(domReadAttributeName, domReadBounds.attributeNames)), limit: s.optional(s.integer(1, domReadBounds.rows)), maxTextPerRow: s.optional(s.integer(1, domReadBounds.textPerRow)), maxNodes: domLimits.maxNodes}),
    'dom.scroll': s.object({document, node, actionId: s.id, block: s.optional(s.enumeration(['start', 'center', 'end']))}),
    'dom.click': s.object({document, node, actionId: s.id}),
    'document.extract': s.object({...scopedRead, fields: s.array(s.enumeration(['text', 'attributes', 'node', 'echo']), 4, 1), structured: s.optional(keys(structuredAttributes))}),
    // A snapshot is a sanitized tree of the same public rows, never HTML, script, screenshot or a body dump.
    'document.snapshot': s.object(scopedRead),
    'document.scroll': s.object({document, context: publicContext, node, authority, actionId: s.id, block: s.enumeration(['start', 'center', 'end']), guards}),
    'document.wait': s.object({...scopedRead, state: s.enumeration(['present', 'absent', 'visible', 'enabled']), pollMs: s.optional(s.integer(bounds.pollMinMs, 1000))}),
    'sdk.read': s.object({...observationRequest, operation: sdk}),
    'fetch.read': s.object({...observationRequest, endpoint, input: s.schema<unknown>(() => true), query: s.optional(s.text(49152, 1)), privateInputs: s.optional(s.array(privateInput, 8)), continuation: s.optional(s.literal('ihg.destinations-catalog')), configurationSource: s.optional(privateResult), maxBodyBytes: s.optional(s.integer(1, bounds.ihgOffersMaxBytes)), publicPaths: s.optional(s.array(pathSchema, 256))}),
    'network.observe': s.object({document, endpoint: s.enumeration(['hilton.login-observer', 'marriott.login-observer']), durationMs: s.optional(s.integer(1, 30000))}),
    'network.read': s.object({observer: handle('observer')}),
    'network.stop': s.object({observer: handle('observer')}),
    'private.prove': s.object({result: privateResult}), // The same captured observation; no new SDK/fetch and no caller paths/salt.
    // Retire one owned result: no injection, fetch, SDK call or navigation; every consumer refuses it afterwards.
    'private.release': s.object({result: privateResult}),
    'public.click': s.object({...effect, observe: s.optional(s.object({root: node, authority, selectors: s.array(selector, bounds.selectors, 1), ...domLimits, waitMs: s.integer(1, 8000)}))}),
    'public.fill': s.object({...effect, value: s.publicText(160, 1)}),
    'human.wait': s.object({tab, purpose: s.literal('sign-in'), durationMs: s.optional(s.integer(1, bounds.humanWaitMs))}),
    // Ordinary traffic can only reference the privately paired, sealed worker delivery.
    'credentials.submit': s.object({document, ticket: handle('credential-ticket'), actionId: s.id, expiresAt: s.timestamp, recipe: s.enumeration(Object.values(credentialRecipes).map(v => v.id))}),
} as const;
export type Method = keyof typeof inputSchemas;
export const outputSchemas = {
    'operation.open': s.object({owner: ownerSchema, resumeProof: s.digest, deadline: s.timestamp}),
    'operation.resume': operationState, 'operation.state': operationState,
    'operation.cancel': s.object({cancelled: s.literal(true), effects: s.enumeration(['none', 'known', 'unknown']), cleanup: s.enumeration(['complete', 'pending', 'unconfirmed'])}),
    'operation.close': s.object({closed: s.literal(true), cleanup: s.enumeration(['complete', 'unconfirmed'])}),
    'tab.create': tabState, 'tab.navigate': tabState, 'tab.state': observedTabState, 'tab.wait': observedTabState,
    'tab.retain': s.object({resource: handle('retained-resource')}), 'tab.adopt': tabState, 'tab.close': s.object({confirmed: s.literal(true)}),
    'destination.observe': s.object({document, rawChanged:s.boolean, normalizedEqual:s.boolean, nodeReplaced:s.boolean, catalog:s.enumeration(['visible','dismissed','ambiguous'])}),
    'url.observe': urlResult, 'url.transform': urlResult,
    'url.compare': s.object({document, relation: s.enumeration(['equal', 'equivalent', 'different'])}),
    'url.navigate': actionResult,
    'document.probe': s.object({document, facts: s.array(fact, 16), visitedNodes: s.integer(0, bounds.domMaxNodes), ...evidence}),
    'dom.read': domReadResult, 'dom.scroll': domEffectResult, 'dom.click': domClickResult, 'document.extract': domResult, 'document.snapshot': domResult, 'document.scroll': actionResult,
    'document.wait': s.object({matched: s.boolean, ...evidence}),
    'sdk.read': observation, 'fetch.read': observation, 'private.prove': observation, 'private.release': ack,
    'network.observe': s.object({observer: handle('observer'), expiresAt: s.timestamp}),
    'network.read': s.object({facts: s.array(fact, 32), result: s.nullable(privateResult), ...evidence}), 'network.stop': ack,
    'public.click': actionResult, 'public.fill': actionResult,
    'human.wait': s.object({ended: s.enumeration(['completed', 'closed'])}),
    'credentials.submit': s.object({actionId: s.id, mechanical: s.enumeration(['submitted', 'not-submitted', 'unknown']), receiptId: s.id, stage: s.optional(s.enumeration(submissionStages))}),
} as const satisfies {[K in Method]: s.Schema<unknown>};
export type Results<M extends Method> = s.Infer<typeof outputSchemas[M]>;
export type Params<M extends Method> = s.Infer<typeof inputSchemas[M]>;
export interface MethodPolicy {capability: string; defaultTimeoutMs: number; maxTimeoutMs: number; maxOutputBytes: number; cancellation: 'stop-read' | 'settle-resources' | 'effect-unknown-after-dispatch'; lane: 'ordinary' | 'credential'; lease: 'site-sequence' | 'exclusive-auth'; errors: typeof errorCodes}
const effectMethods: readonly Method[] = ['tab.navigate', 'url.navigate', 'document.scroll', 'dom.scroll', 'dom.click', 'public.click', 'public.fill', 'credentials.submit'];
const resourceMethods: readonly Method[] = ['operation.open', 'operation.cancel', 'operation.close', 'tab.create', 'tab.close', 'tab.retain', 'tab.adopt', 'human.wait', 'network.observe', 'network.stop', 'private.release'];
const timeouts: Partial<Record<Method, [number, number]>> = {
    'operation.open': [45000, 120000], 'operation.close': [10000, 30000], 'operation.cancel': [10000, 30000],
    'tab.create': [15000, 30000], 'tab.navigate': [15000, 30000], 'tab.wait': [30000, 60000], 'tab.close': [10000, 30000],
    'document.wait': [10000, 30000], 'sdk.read': [11500, 15000], 'fetch.read': [20000, 70000],
    'network.observe': [2500, 5000], 'human.wait': [900000, 900000],
    'credentials.submit': [15000, 30000], 'public.fill': [5000, 10000], 'public.click': [10000, 15000],
};
export const methods = Object.fromEntries((Object.keys(inputSchemas) as Method[]).map(method => [method, {
    capability: 'hotels.' + method + '.v1', defaultTimeoutMs: timeouts[method]?.[0] ?? 2500, maxTimeoutMs: timeouts[method]?.[1] ?? 10000,
    maxOutputBytes: ['dom.read', 'document.extract', 'document.snapshot', 'public.click'].includes(method) ? bounds.domExportBytes : ['fetch.read', 'sdk.read', 'private.prove'].includes(method) ? bounds.outboundBytes : 16384,
    cancellation: effectMethods.includes(method) ? 'effect-unknown-after-dispatch' : resourceMethods.includes(method) ? 'settle-resources' : 'stop-read',
    lane: method === 'credentials.submit' ? 'credential' : 'ordinary',
    lease: ['credentials.submit', 'human.wait', 'network.observe', 'network.read', 'network.stop'].includes(method) ? 'exclusive-auth' : 'site-sequence', errors: errorCodes,
}])) as Record<Method, MethodPolicy>;
export const extendedCapabilities = ['hotels.dom-24000.v1', 'hotels.ihg-offers-4m.v1', 'hotels.tab-observation-budget.v1', 'hotels.tab-unregistered-observation.v1'] as const;
export const connectorCapabilities = [...Object.values(methods).map(v => v.capability), ...extendedCapabilities];
/** 2.10.1: the larger explicit observation budgets a client may request only after it
 * negotiated `hotels.tab-observation-budget.v1` (a required capability of the new harness).
 * `tab.state` and public `document.probe` stay snapshots with a 60 s maximum; `tab.wait` may
 * use the remaining original operation budget. These are bounds, not a promise that a
 * renderer answers within them. Omitted-timeout defaults (`methods[...].defaultTimeoutMs`)
 * and every other method's maximum are unchanged. */
export const tabObservationBudget = {capability: extendedCapabilities[2], maxTimeoutMs: {'tab.state': 60000, 'document.probe': 60000, 'tab.wait': bounds.operationMaxMs}} as const;
/** 2.10.1c (contract 4c): a client that negotiated this capability may send literal
 * `observeUnregistered: true` on `tab.state`/`tab.wait`; only such a request may receive
 * `pageDisposition: 'unregistered'`. Without it the request is update-required. */
export const tabUnregisteredObservation = {capability: extendedCapabilities[3]} as const;
/** The largest explicit timeout `method` accepts under `capabilities`. */
export function maxTimeoutMs(method: Method, capabilities: readonly string[]): number {
    const extended = (tabObservationBudget.maxTimeoutMs as Partial<Record<Method, number>>)[method];
    return extended !== undefined && capabilities.includes(tabObservationBudget.capability) ? extended : methods[method].maxTimeoutMs;
}
const capability = s.text(96, 1, /^[a-z][a-z0-9.-]*$/);
const version = s.text(64, 1, /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/);
export const clientHelloSchema = s.object({clientId: s.id, logicVersion: version, protocols: s.array(s.object({major: s.integer(1, 65535), minMinor: s.integer(0, 65535), maxMinor: s.integer(0, 65535)}), 8, 1), requiredCapabilities: s.array(capability, 96)});
export const connectorHelloSchema = s.object({release: version, build: s.digest, protocol: s.object({major: s.integer(1, 65535), minor: s.integer(0, 65535)}), capabilities: s.array(capability, 96), registryVersion: s.literal(1)});
/** 2.7.1: the error-diagnostic opt-in. This is a client opt-in, NOT an advertised version:
 * connectorProtocol stays 1.0. A client hello whose major-1 range also includes this minor
 * accepts the optional `diagnostic` field of a `document-changed` error; every other peer
 * receives the code-only error exactly as before. A pre-2.7.1 connector negotiates such a hello
 * as 1.0 and sends code-only errors. */
export const refusalDiagnosticMinor = 1;
export function acceptsRefusalDiagnostic(hello: unknown): boolean {
    return clientHelloSchema.check(hello) && hello.protocols.some(p => p.major === connectorProtocol.major && p.minMinor <= refusalDiagnosticMinor && p.maxMinor >= refusalDiagnosticMinor);
}
export type Compatibility = {ok: true; protocol: {major: number; minor: number}} | {ok: false; code: 'invalid-input' | 'update-required'};
/** Pure negotiation. Consumer logicVersion and connector release/build are independent.
 * There is deliberately no installation/reload/update callback or fallback here. */
export function negotiate(client: unknown, connector: unknown): Compatibility {
    if (!clientHelloSchema.check(client) || !connectorHelloSchema.check(connector) || client.protocols.some(p => p.minMinor > p.maxMinor)) return {ok: false, code: 'invalid-input'};
    return client.protocols.some(p => p.major === connector.protocol.major && p.minMinor <= connector.protocol.minor && p.maxMinor >= connector.protocol.minor) && client.requiredCapabilities.every(c => connector.capabilities.includes(c)) ? {ok: true, protocol: connector.protocol} : {ok: false, code: 'update-required'};
}
export const commandSchema = s.bounded(s.object({protocol: s.literal(1), requestId: s.id, owner: ownerSchema, method: keys(inputSchemas), deadline: s.timestamp, timeoutMs: s.optional(s.integer(1, bounds.operationMaxMs)), params: s.schema<unknown>(() => true)}), bounds.commandBytes);
export type Command = s.Infer<typeof commandSchema>;
export const replySchema = s.bounded(s.union(
    s.object({protocol: s.literal(1), requestId: s.id, owner: ownerSchema, method: keys(inputSchemas), ok: s.literal(true), result: s.schema<unknown>(() => true)}),
    s.object({protocol: s.literal(1), requestId: s.id, owner: ownerSchema, method: keys(inputSchemas), ok: s.literal(false), error: errorSchema}),
), bounds.outboundBytes);
/** Provider-scoped wire rules are registry data; the contract holds no provider checks. */
const observeSource = (id: unknown) => typeof id === 'string' && Object.hasOwn(urlObserveSources, id) ? urlObserveSources[id as keyof typeof urlObserveSources] : undefined;
const retainedPurposeOwner = (id: unknown) => typeof id === 'string' && Object.hasOwn(wireOwnership.retainedPurposes, id) ? wireOwnership.retainedPurposes[id] : undefined;
const presentationValues = Object.values(urlPresentation).flatMap(values => Object.entries(values ?? {}));
const observerFacts: readonly string[] = Object.values(endpoints).filter((rule: EndpointClass) => rule.mode === 'observe').flatMap((rule: EndpointClass) => [...rule.facts]);
export interface ValidationContext {capabilities: readonly string[]; provider: 'hilton' | 'ihg' | 'marriott'; now: number; operationDeadline: number; owner: OperationOwner; lane: 'ordinary' | 'credential'; lease: 'site-sequence' | 'exclusive-auth'}
export type Validation = {ok: true; deadline: number} | {ok: false; code: ErrorCode};
/** The operation deadline is fixed at admission, not renewed on socket reconnect,
 * polling or human progress. Nested cleanup calls receive the same absolute end. */
export function resolveDeadline(method: Method, now: number, operationDeadline: number, requestDeadline: number, timeoutMs = methods[method].defaultTimeoutMs, maximumMs = methods[method].maxTimeoutMs): number | null {
    if (![now, operationDeadline, requestDeadline, timeoutMs].every(Number.isSafeInteger) || now < 0 || timeoutMs < 1 || timeoutMs > maximumMs) return null;
    const end = Math.min(operationDeadline, requestDeadline, now + timeoutMs); return end > now ? end : null;
}
export function validateCommand(value: unknown, context: ValidationContext): Validation {
    const fail = (code: ErrorCode): Validation => ({ok: false, code});
    if (!commandSchema.check(value) || !inputSchemas[value.method].check(value.params)) return fail('invalid-input');
    const policy = methods[value.method], p = value.params as Record<string, any>;
    if (value.owner.clientId !== context.owner.clientId || value.owner.operationId !== context.owner.operationId || value.owner.epoch !== context.owner.epoch) return fail('ownership-mismatch');
    // A budget above the legacy maximum needs the negotiated observation-budget capability.
    const maximum = maxTimeoutMs(value.method, context.capabilities);
    if (value.timeoutMs !== undefined && value.timeoutMs > maximum) return fail(value.timeoutMs <= maxTimeoutMs(value.method, [tabObservationBudget.capability]) ? 'update-required' : 'invalid-input');
    if (!context.capabilities.includes(policy.capability)) return fail('update-required');
    if (policy.lane !== context.lane || policy.lease === 'exclusive-auth' && context.lease !== 'exclusive-auth') return fail('unauthorized-action');
    if ((p.maxNodes > bounds.domDefaultNodes || p.observe?.maxNodes > bounds.domDefaultNodes) && !context.capabilities.includes(extendedCapabilities[0])) return fail('update-required');
    if (p.observeUnregistered === true && !context.capabilities.includes(tabUnregisteredObservation.capability)) return fail('update-required');
    if (p.context && !wireOwnership.publicContext.includes(context.provider) || value.method === 'destination.observe' && !wireOwnership.destinationObserve.includes(context.provider)) return fail('unauthorized-action');
    if (value.method.startsWith('url.')) {
        const recipe = value.method === 'url.transform' ? urlTransformRecipes[p.recipe as keyof typeof urlTransformRecipes] : value.method === 'url.compare' ? urlComparisonRecipes[p.recipe as keyof typeof urlComparisonRecipes] : value.method === 'url.navigate' ? urlNavigationRecipes[p.recipe as keyof typeof urlNavigationRecipes] : null;
        const source = observeSource(p.source);
        if (recipe && recipe.provider !== context.provider || source && source.provider !== context.provider) return fail('unauthorized-action');
    }
    if (p.provider && p.provider !== context.provider) return fail('ownership-mismatch');
    if (p.route && (routeClasses[p.route as RouteClass].provider !== context.provider || !routeAllowed(p.route, p.href))) return fail('unauthorized-origin');
    if ((value.method === 'tab.create' || value.method === 'tab.navigate') && p.route === undefined && !originHref(p.href, context.provider)) return fail('unauthorized-origin');
    if (retainedPurposeOwner(p.purpose) && retainedPurposeOwner(p.purpose) !== context.provider) return fail('unauthorized-action');
    if (p.authority) {
        const rule = authorities[p.authority as AuthorityId];
        if (rule.provider !== context.provider) return fail('unauthorized-action');
        const intent = value.method === 'public.click' ? 'click' : value.method === 'public.fill' ? 'fill' : value.method === 'document.scroll' ? 'scroll' : null;
        if (intent && !(rule.actions as readonly string[]).includes(intent)) return fail('unauthorized-action');
        if (p.fields && p.fields.some((f: string) => !(rule.reads as readonly string[]).includes(f))) return fail('unauthorized-projection');
        if (value.method === 'document.snapshot' && !(rule.reads as readonly string[]).includes('text')) return fail('unauthorized-projection');
    }
    if (p.structured && structuredAttributes[p.structured as keyof typeof structuredAttributes].authority !== p.authority) return fail('unauthorized-projection');
    if (p.observe) { const rule = authorities[p.observe.authority as AuthorityId]; if (rule.provider !== context.provider || !(rule.reads as readonly string[]).includes('text')) return fail('unauthorized-projection'); }
    if (value.method === 'sdk.read' && sdkOperations[p.operation as SdkOperation].provider !== context.provider) return fail('unauthorized-origin');
    if(value.method==='document.probe'){
        if(p.facts.some((id:string)=>Object.hasOwn(wireOwnership.probeFacts,id)&&wireOwnership.probeFacts[id]!==context.provider))return fail('unauthorized-origin');
        if(p.facts.some((id:string)=>wireOwnership.contextProbeFacts.includes(id))?!p.context:p.context!==undefined)return fail('invalid-input');
    }
    if (value.method === 'fetch.read') {
        const rule: EndpointClass = endpoints[p.endpoint as EndpointId];
        if (rule.provider !== context.provider || rule.mode !== 'fetch') return fail('unauthorized-endpoint');
        if (p.continuation && configurationContinuations[p.continuation as keyof typeof configurationContinuations]?.source !== p.endpoint || p.configurationSource && !Object.values(configurationContinuations).some(c => c.sink === p.endpoint)) return fail('unauthorized-endpoint');
        if (!rule.input.check(p.input) || p.maxBodyBytes !== undefined && p.maxBodyBytes > rule.maxBodyBytes) return fail('invalid-input');
        if (p.maxBodyBytes > bounds.fetchDefaultBytes && !context.capabilities.includes(extendedCapabilities[1])) return fail('update-required');
        if (rule.graph ? !validateReadDocument(p.query ?? readDocuments[rule.graph as GraphOperation], readDocumentPolicies(rule.graph as GraphOperation)) : p.query !== undefined) return fail('graphql-rejected');
        if (p.publicPaths && p.publicPaths.some((path: s.Infer<typeof pathSchema>) => !publicPathAllowed(rule.projection, path))) return fail('unauthorized-projection');
        if (p.privateInputs?.some((binding: s.Infer<typeof privateInput>) => { const pair = privatePairs[binding.pair]; return !pair || pair.source.kind !== 'captured-result' || pair.sink.endpoint !== p.endpoint || pair.provider !== context.provider; })) return fail('unauthorized-endpoint');
        if (new Set(p.privateInputs?.map((b: s.Infer<typeof privateInput>) => b.pair) ?? []).size !== (p.privateInputs?.length ?? 0)) return fail('invalid-input');
    }
    if (value.method === 'network.observe' && endpoints[p.endpoint as EndpointId].provider !== context.provider) return fail('unauthorized-endpoint');
    if (value.method === 'credentials.submit' && (credentialRecipes[context.provider].id !== p.recipe || p.expiresAt <= context.now || p.expiresAt > Math.min(context.operationDeadline, value.deadline))) return fail('invalid-input');
    const timeout = resolveLimits(value).timeoutMs;
    const deadline = resolveDeadline(value.method, context.now, context.operationDeadline, value.deadline, timeout, maximum);
    return deadline === null ? fail(value.deadline <= context.now || context.operationDeadline <= context.now ? 'timeout' : 'invalid-input') : {ok: true, deadline};
}
/** Success validates its method's shape and full frame budget. Export policy is
 * additionally checked against the originating command/captured ledger below. */
export function validReply(value: unknown): boolean {
    return replySchema.check(value) && (!value.ok || outputSchemas[value.method].check(value.result) && s.jsonBytes(value) <= methods[value.method].maxOutputBytes);
}
export function resultEvidenceValid(value: {complete: boolean; limit: string | null}): boolean { return value.complete === (value.limit === null); }
export function publicObservationValid(value: unknown, projection: Projection, identities: readonly string[], facts: readonly string[]): boolean {
    return observation.check(value) && resultEvidenceValid(value) && value.structure.every(v => structuralPathAllowed(projection, v.path) && (v.length === undefined || v.kind === 'array')) && value.public.length <= projection.maxEntries && value.public.every(c => publicPathAllowed(projection, c.path) && (typeof c.value !== 'string' || c.value.length <= projection.maxTextLength)) && value.identities.length === identities.length && new Set(value.identities.map(i => i.id)).size === identities.length && value.identities.every(i => identities.includes(i.id) && (i.shape === 'valid' ? i.digest !== null : i.digest === null)) && value.facts.every(f => facts.includes(f.id));
}

export interface ResolvedLimits {timeoutMs: number; maxOutputBytes: number; maxNodes: number; maxRows: number; maxDomBytes: number; maxBodyBytes: number | null; pollMs: number}
/** Call only after validateCommand; lower caller bounds can never enlarge policy. */
export function resolveLimits(command: Command): ResolvedLimits {
    const p = command.params as Record<string, any>, policy = methods[command.method];
    const rule = command.method === 'fetch.read' ? endpoints[p.endpoint as EndpointId] as EndpointClass : null;
    const sdkRule = command.method === 'sdk.read' ? sdkOperations[p.operation as SdkOperation] : null;
    const defaultTimeout = rule?.timeoutMs ?? sdkRule?.timeoutMs ?? policy.defaultTimeoutMs;
    // validateCommand already refused a budget above this peer's negotiated maximum.
    const policyMaximum = maxTimeoutMs(command.method, [tabObservationBudget.capability]);
    const maximumTimeout = Math.min(policyMaximum, rule?.maxTimeoutMs ?? sdkRule?.maxTimeoutMs ?? policyMaximum);
    return {timeoutMs: Math.min(command.timeoutMs ?? defaultTimeout, maximumTimeout, command.method === 'human.wait' ? p.durationMs ?? bounds.humanWaitMs : Infinity), maxOutputBytes: policy.maxOutputBytes, maxNodes: p.maxNodes ?? bounds.domDefaultNodes, maxRows: p.maxRows ?? bounds.documentRows, maxDomBytes: p.maxBytes ?? bounds.domExportBytes, maxBodyBytes: rule ? p.maxBodyBytes ?? rule.defaultBodyBytes : null, pollMs: p.pollMs ?? bounds.pollDefaultMs};
}
export type ConnectorProtocolVersion = typeof connectorProtocol;

/** `observationDigest` (connector session copy): `observationDigest()` of the captured observation,
 * kept instead of a second full copy; `observation` itself where a client keeps it. */
export interface CapturedObservationPolicy {projection: Projection; identities: readonly string[]; facts: readonly string[]; salt: string; result: Handle; observation?: unknown; observationDigest?: string}
/** A non-cryptographic 64-bit digest (two FNV-1a lanes, plus the length) of a value's JSON. The
 * session keeps it instead of a payload copy: the self-consistency check that private.prove repeats
 * the very observation its executor captured, and a repeated request ID's command fingerprint. */
export function jsonDigest(value: unknown): string {
    const text = JSON.stringify(value) ?? '';
    let a = 0x811c9dc5, b = 0x01000193 ^ 0x9e3779b9;
    for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 15); }
    return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0') + text.length.toString(16);
}
export const observationDigest = jsonDigest;
/** Semantic reply validation belongs at both bridge boundaries. Captured policy
 * comes from the connector ledger/client's original request, never reply data. */
export function replyMatchesCommand(value: unknown, command: Command, capture?: CapturedObservationPolicy): boolean {
    if (!replySchema.check(value) || !validReply(value) || value.requestId !== command.requestId || value.method !== command.method || value.owner.clientId !== command.owner.clientId || value.owner.operationId !== command.owner.operationId || value.owner.epoch !== command.owner.epoch) return false;
    if (!value.ok) return true;
    const result = value.result as Record<string, any>, params = command.params as Record<string, any>;
    if (result.document && params.document && result.document.id !== params.document.id) return false;
    if (result.actionId && result.actionId !== params.actionId) return false;
    if (Object.hasOwn(result, 'complete') && !resultEvidenceValid(result as any)) return false;
    // 2.10.1c: the location fact only answers a request that asked for it; a complete wait stays complete.
    if (result.pageDisposition !== undefined && (params.observeUnregistered !== true || value.method === 'tab.wait' && params.ready === 'complete' && result.ready !== 'complete')) return false;
    if (value.method === 'operation.open' && (result.owner.clientId !== command.owner.clientId || result.owner.operationId !== command.owner.operationId || result.owner.epoch !== command.owner.epoch || result.deadline > command.deadline)) return false;
    if ((value.method === 'url.observe' || value.method === 'url.transform') && result.route === null) {
        // An unregistered-path document of the provider origin: the current document only.
        if (value.method !== 'url.observe' || params.source !== 'current-document' || typeof result.href !== 'string') return false;
    } else if (value.method === 'url.observe' || value.method === 'url.transform') {
        const rule = routeClasses[result.route as RouteClass];
        const extra = Object.keys(urlPresentation[result.route as RouteClass] ?? {});
        if (result.public.some((v: any) => presentationValues.some(([key, fixed]) => v.key === key && v.value !== fixed))) return false;
        if (new Set(result.public.map((v: any) => v.key)).size !== result.public.length || result.public.some((v: any) => !(rule.query as readonly string[]).includes(v.key) && !extra.includes(v.key))) return false;
        const source = observeSource(params.source);
        if (source && result.route !== source.route || value.method === 'url.transform' && !Object.values(urlTransformRecipes).some(r => r.route === result.route)) return false;
    }
    if (value.method === 'document.probe' && (result.visitedNodes > (params.maxNodes ?? bounds.domDefaultNodes) || result.facts.some((f: s.Infer<typeof fact>) => !params.facts.includes(f.id)))) return false;
    if (value.method === 'dom.read') {
        // Rows within the caller's bounds; attributes only the requested names; text only when requested.
        const names: readonly string[] = params.fields.includes('attributes') ? params.attributeNames ?? [] : [];
        if (result.visitedNodes > (params.maxNodes ?? bounds.domDefaultNodes) || result.rows.length > (params.limit ?? domReadBounds.rows) || result.rows.length > result.total) return false;
        if (result.rows.some((row: s.Infer<typeof domReadRow>) => row.text !== undefined && (!params.fields.includes('text') || row.text.length > (params.maxTextPerRow ?? domReadBounds.textPerRow)) || row.attributes !== undefined && row.attributes.some(a => !names.includes(a.name)) || row.tag !== undefined && !params.fields.includes('tag') || row.node !== undefined && !params.fields.includes('node'))) return false;
    }
    if (['document.extract', 'document.snapshot'].includes(value.method)) {
        const rule = authorities[params.authority as AuthorityId];
        if (result.visitedNodes > (params.maxNodes ?? bounds.domDefaultNodes) || result.rows.length > (params.maxRows ?? bounds.documentRows) || s.jsonBytes(result) > (params.maxBytes ?? bounds.domExportBytes)) return false;
        if (result.rows.some((row: s.Infer<typeof domRow>) => row.text !== undefined && !publicEvidenceValue(row.text) || row.echo && !publicEvidenceValue(row.echo.value) || row.text !== undefined && !(rule.reads as readonly string[]).includes('text') || row.attributes?.some(a => !rule.attributes.includes(a.name) || !publicValueAllowed(params.authority, [a.name], a.value)) || row.echo && (!(rule.reads as readonly string[]).includes('echo') || echoControls[row.echo.id].authority !== params.authority) || row.structured && (row.structured.id !== params.structured || !row.structured.cells.every(c => c.responsePath === undefined && publicPathAllowed(structuredAttributes[row.structured!.id].projection, c.path) && publicValueAllowed(row.structured!.id, c.path, c.value)) || row.structured.facts.some(f => !(structuredAttributes[row.structured!.id].facts as readonly string[]).includes(f.id))))) return false;
    }
    if (result.observation) {
        if (value.method !== 'public.click' || !params.observe) return false;
        const readCommand: Command = {...command, method: 'document.extract', params: {...params.observe, document: params.document, fields: ['text', 'node']}};
        for (const part of [result.observation.before, result.observation.after]) if (!replyMatchesCommand({...value, method: 'document.extract', result: part}, readCommand)) return false;
    }
    if (['fetch.read', 'sdk.read', 'private.prove'].includes(value.method) && result.capturedAt > command.deadline) return false;
    if (value.method === 'fetch.read') {
        const rule = endpoints[params.endpoint as EndpointId] as EndpointClass;
        if (result.salt !== params.salt || !publicObservationValid(result, rule.projection, rule.identities, rule.facts)) return false;
        const graph = rule.graph ? validateReadDocument(params.query ?? readDocuments[rule.graph as GraphOperation], readDocumentPolicies(rule.graph as GraphOperation)) : null;
        if ([...result.public, ...result.structure].some((cell: {path: (string | number)[]; responsePath?: (string | number)[]}) => graph ? cell.path.length > 0 && !graphResponsePathAllowed(graph, cell.path, cell.responsePath) : cell.responsePath !== undefined)) return false;
        if (result.public.some((cell: s.Infer<typeof publicCell>) => !publicValueAllowed(params.endpoint, cell.path, cell.value))) return false;
        if (params.publicPaths && result.public.some((c: s.Infer<typeof publicCell>) => !params.publicPaths.some((p: unknown) => JSON.stringify(p) === JSON.stringify(c.path)))) return false;
    }
    if (value.method === 'sdk.read') {
        const rule = sdkOperations[params.operation as SdkOperation];
        const projection: Projection = {publicPaths: rule.publicPaths, privatePaths: [], maxEntries: 8, maxTextLength: 128};
        if (result.salt !== params.salt || !publicObservationValid(result, projection, rule.identities, rule.facts) || [...result.public, ...result.structure].some(cell => cell.responsePath !== undefined) || result.public.some((cell: s.Infer<typeof publicCell>) => !publicValueAllowed(params.operation, cell.path, cell.value))) return false;
    }
    if (value.method === 'private.prove') {
        if (!capture || result.result.id !== params.result.id || result.result.id !== capture.result.id || result.salt !== capture.salt || !publicObservationValid(result, capture.projection, capture.identities, capture.facts) || (capture.observation !== undefined ? JSON.stringify(result) !== JSON.stringify(capture.observation) : capture.observationDigest === undefined || observationDigest(result) !== capture.observationDigest)) return false;
    }
    if (value.method === 'network.read' && result.facts.some((f: s.Infer<typeof fact>) => !observerFacts.includes(f.id))) return false;
    return true;
}

/** Typed consumer-facing discriminated unions, separate from the untrusted wire envelope. */
export type Request<M extends Method = Method> = {[K in M]: Omit<Command, 'method' | 'params'> & {method: K; params: Params<K>}}[M];
export type Reply<M extends Method = Method> = {[K in M]: {protocol: 1; requestId: string; owner: OperationOwner; method: K} & ({ok: true; result: Results<K>} | {ok: false; error: {code: ErrorCode; diagnostic?: RefusalDiagnostic}})}[M];

/** Intent/retention interfaces only; N2 owns persistence and the state machine.
 * open proposes a fresh operationId bound to the authenticated clientId; epoch
 * comes from the connector. Reconnect retains that tuple and its resume proof.
 */
export interface TabCreationIntent {intentId: string; owner: OperationOwner; provider: 'hilton' | 'ihg' | 'marriott'; route: RouteClass | null; stage: 'intent-recorded' | 'staging-created' | 'ledger-recorded' | 'navigated'; tab: Handle | null}
export interface RetainedResourceBinding {
    resource: Handle & {kind: 'retained-resource'};
    /** Ruling 6: the exact stored `hotelInstallationIdV1` (64 lowercase hex,
     * `s.installationId`), identical to discovery's and the ledger's value. It is
     * neither a connector namespace nor a key ID; never emitted in results or logs. */
    installationId: string;
    epoch: string;
    provider: 'ihg';
    purpose: 'ihg-anchor';
    state: 'retained' | 'claimed' | 'quarantined' | 'close-unconfirmed';
    continuityProven: boolean;
    previousLeaseEnded: boolean;
}
/** The one explicit cross-operation transfer. A retained reference is not an
 * ordinary tab handle: N2 consults the durable installation ledger and issues NEW
 * handles owned by the adopting operation. Never adopt old/unknown epochs or
 * infer continuity from a missing/delayed startup notification or a page marker. */
export function retainedResourceAdmissible(binding: RetainedResourceBinding, installationId: string, epoch: string): boolean {
    return handleSchema.check(binding.resource) && binding.resource.kind === 'retained-resource' && binding.installationId === installationId && binding.epoch === epoch && s.id.check(epoch) && retainedPurposeOwner(binding.purpose) !== undefined && retainedPurposeOwner(binding.purpose) === binding.provider && binding.state === 'retained' && binding.continuityProven && binding.previousLeaseEnded;
}
