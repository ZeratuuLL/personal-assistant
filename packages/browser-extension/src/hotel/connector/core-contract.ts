/** The hotel connector's provider-neutral wire core: the envelope, errors, bounds, owners and
 * handles, the hellos and negotiation, and the session's own `operation.*` methods. The new build
 * carries only this; its browser work goes through the browser primitives (primitives/), never a
 * hotel method. The extension no longer carries the Hotels 1.0 method table; the harness keeps its
 * own compatibility copy for the incumbent build (hotel-harness/src/connector/compat/).
 * The transport takes the contract set it serves (`ContractSet`). */
import * as s from './schema.js';
import {hotelConnectorSources} from '../../primitives/source-origins.js';

/** A hotel source the connector serves (permission data: source-origins hotelConnectorSources). */
export type HotelSource = typeof hotelConnectorSources[number];

/** The URL refusal classes a `document-changed` diagnostic may name (url-policy `urlRefusalClasses`). */
const refusalClasses = ['added-key', 'removed-key', 'changed-value', 'reordered-duplicate', 'path', 'origin', 'fragment', 'pending-navigation', 'document-replaced', 'malformed'] as const;
export const submissionStages = ['budget', 'inspect', 'inspect-unknown-page', 'inspect-challenge', 'inspect-access-denied', 'inspect-changed', 'inspect-pending', 'inspect-deadline', 'inspect-tab', 'inspect-script', 'inspect-no-document', 'inspect-path', 'inspect-rows', 'inspect-result', 'observer', 'fill', 'readiness', 'submit', 'observe', 'done', 'error'] as const;
export type SubmissionStage = typeof submissionStages[number];
export const connectorProtocol = {major: 1, minor: 0} as const;
export const bounds = {
    commandBytes: 64 * 1024, outboundBytes: 4 * 1024 * 1024, operationBufferedBytes: 8 * 1024 * 1024,
    fetchDefaultBytes: 2 * 1024 * 1024,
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
export const refusalDiagnosticSchema = s.object({refusalClass: s.optional(s.enumeration(refusalClasses)), addedUnregisteredOnly: s.optional(s.boolean), registeredSame: s.optional(s.boolean), channel: s.optional(refusalChannelSchema), pageCheck: s.optional(s.enumeration(pageChecks)),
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
export interface HandleBinding {handle: Handle; owner: OperationOwner; provider: HotelSource; tab?: string; document?: string; connected: boolean; quarantined: boolean}
export function ownsHandle(owner: OperationOwner, reference: Handle, binding: HandleBinding, document?: string): boolean {
    return ownerSchema.check(owner) && handleSchema.check(reference) && binding.owner.clientId === owner.clientId && binding.owner.operationId === owner.operationId && binding.owner.epoch === owner.epoch && binding.handle.kind === reference.kind && binding.handle.id === reference.id && binding.connected && !binding.quarantined && (document === undefined || binding.document === document);
}

// ---------- the session's own methods ----------
const empty = s.object({});
const operationState = s.object({state: s.enumeration(['queued', 'active', 'cancelling', 'settling', 'closed']), deadline: s.timestamp, creationStopped: s.boolean});
export const operationInputSchemas = {
    'operation.open': s.object({provider: s.enumeration(hotelConnectorSources), purpose: s.enumeration(['search', 'authentication']), durationMs: s.optional(s.integer(1, bounds.operationMaxMs)), admissionMs: s.optional(s.integer(1, bounds.admissionMaxMs))}),
    'operation.resume': s.object({resumeProof: s.digest}),
    'operation.state': empty, 'operation.cancel': empty, 'operation.close': empty,
} as const;
export const operationOutputSchemas = {
    'operation.open': s.object({owner: ownerSchema, resumeProof: s.digest, deadline: s.timestamp}),
    'operation.resume': operationState, 'operation.state': operationState,
    'operation.cancel': s.object({cancelled: s.literal(true), effects: s.enumeration(['none', 'known', 'unknown']), cleanup: s.enumeration(['complete', 'pending', 'unconfirmed'])}),
    'operation.close': s.object({closed: s.literal(true), cleanup: s.enumeration(['complete', 'unconfirmed'])}),
} as const satisfies {[K in keyof typeof operationInputSchemas]: s.Schema<unknown>};
export type OperationMethod = keyof typeof operationInputSchemas;
export type OperationParams<M extends OperationMethod> = s.Infer<typeof operationInputSchemas[M]>;
export type OperationResults<M extends OperationMethod> = s.Infer<typeof operationOutputSchemas[M]>;
export interface MethodPolicy {capability: string; defaultTimeoutMs: number; maxTimeoutMs: number; maxOutputBytes: number; cancellation: 'stop-read' | 'settle-resources' | 'effect-unknown-after-dispatch'; lane: 'ordinary' | 'credential'; lease: 'site-sequence' | 'exclusive-auth'; errors: typeof errorCodes}
/** The capability of a method: one name per method and version, in every contract set. */
export const methodCapability = (method: string): string => 'hotels.' + method + '.v1';
const operationTimeouts: Partial<Record<OperationMethod, [number, number]>> = {'operation.open': [45000, 120000], 'operation.close': [10000, 30000], 'operation.cancel': [10000, 30000]};
export const operationMethods = Object.fromEntries((Object.keys(operationInputSchemas) as OperationMethod[]).map(method => [method, {
    capability: methodCapability(method), defaultTimeoutMs: operationTimeouts[method]?.[0] ?? 2500, maxTimeoutMs: operationTimeouts[method]?.[1] ?? 10000, maxOutputBytes: 16384,
    cancellation: method === 'operation.open' || method === 'operation.cancel' || method === 'operation.close' ? 'settle-resources' : 'stop-read', lane: 'ordinary', lease: 'site-sequence', errors: errorCodes,
}])) as Record<OperationMethod, MethodPolicy>;

// ---------- capabilities, hellos and negotiation ----------
export const presentationObservationCapability = 'hotels.presentation-observation.v1' as const;
export const presentationEventsCapability = 'hotels.presentation-events.v1' as const;
export const cleanupObservationCapability = 'hotels.cleanup-observation.v1' as const;
export const cleanupTabsObservationCapability = 'hotels.cleanup-tabs-observation.v1' as const;
/** The reserved credential lane (credentials/channel.ts): the credential worker's prepared route requires
 * it to reach the lane. It names the lane's 1.0 method capability; no ordinary session serves that method. */
export const credentialLaneCapability = methodCapability('credentials.submit');
const capability = s.text(96, 1, /^[a-z][a-z0-9.-]*$/);
const version = s.text(64, 1, /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/);
export const clientHelloSchema = s.object({clientId: s.id, logicVersion: version, protocols: s.array(s.object({major: s.integer(1, 65535), minMinor: s.integer(0, 65535), maxMinor: s.integer(0, 65535)}), 8, 1), requiredCapabilities: s.array(capability, 96), observations: s.optional(s.array(s.literal('human-presentation.v1'), 1, 1))});
export const presentationObservationSchema = s.bounded(s.object({presentation: s.enumeration(['not-observed', 'attempted', 'acknowledged'])}), 64);
export type PresentationObservation = s.Infer<typeof presentationObservationSchema>;
export const cleanupTabsSchema = s.enumeration(['retained-release', 'close-item', 'event-drain', 'ledger-unconfirmed', 'unknown']);
export type CleanupTabs = s.Infer<typeof cleanupTabsSchema>;
export const cleanupObservationSchema = s.bounded(s.object({cleanup: s.enumeration(['complete', 'primitives-unconfirmed', 'credentials-unconfirmed', 'tabs-unconfirmed', 'multiple-unconfirmed', 'lease-release-refused', 'deadline', 'unknown']), tabs: s.optional(cleanupTabsSchema)}), 128);
export type CleanupObservation = s.Infer<typeof cleanupObservationSchema>;
export const humanPresentationEventSchema = s.bounded(s.object({type: s.literal('human-presentation'), protocol: s.literal(1), requestId: s.id, owner: ownerSchema, method: s.literal('human.wait'), stage: s.enumeration(['attempted', 'acknowledged'])}), 512);
export type HumanPresentationEvent = s.Infer<typeof humanPresentationEventSchema>;
export function acceptsPresentationObservation(hello: unknown, capabilities: readonly string[]): boolean {
    return capabilities.includes(presentationObservationCapability) && clientHelloSchema.check(hello) && hello.observations?.[0] === 'human-presentation.v1';
}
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
    if (client.requiredCapabilities.includes(cleanupTabsObservationCapability) && !client.requiredCapabilities.includes(cleanupObservationCapability)) return {ok: false, code: 'invalid-input'};
    if (client.observations !== undefined && !acceptsPresentationObservation(client, connector.capabilities)) return {ok: false, code: 'update-required'};
    return client.protocols.some(p => p.major === connector.protocol.major && p.minMinor <= connector.protocol.minor && p.maxMinor >= connector.protocol.minor) && client.requiredCapabilities.every(c => connector.capabilities.includes(c)) ? {ok: true, protocol: connector.protocol} : {ok: false, code: 'update-required'};
}

// ---------- the envelope ----------
/** One command or reply on the wire, of any contract set; a set's schemas narrow `method` and `params`. */
export interface WireCommand {protocol: 1; requestId: string; owner: OperationOwner; method: string; deadline: number; timeoutMs?: number | undefined; params?: unknown}
export type WireReply = {protocol: 1; requestId: string; owner: OperationOwner; method: string; observation?: PresentationObservation | undefined} &
    ({ok: true; result?: unknown; cleanupObservation?: CleanupObservation | undefined} | {ok: false; error: {code: ErrorCode; diagnostic?: RefusalDiagnostic | undefined}});
/** The command and reply schemas over a set's method names. */
export function envelopeSchemas<const M extends string>(names: readonly M[]) {
    const method = s.enumeration(names);
    const commandSchema = s.bounded(s.object({protocol: s.literal(1), requestId: s.id, owner: ownerSchema, method, deadline: s.timestamp, timeoutMs: s.optional(s.integer(1, bounds.operationMaxMs)), params: s.schema<unknown>(() => true)}), bounds.commandBytes);
    const replySchema = s.bounded(s.union(
        s.object({protocol: s.literal(1), requestId: s.id, owner: ownerSchema, method, ok: s.literal(true), result: s.schema<unknown>(() => true), observation: s.optional(presentationObservationSchema), cleanupObservation: s.optional(cleanupObservationSchema)}),
        s.object({protocol: s.literal(1), requestId: s.id, owner: ownerSchema, method, ok: s.literal(false), error: errorSchema, observation: s.optional(presentationObservationSchema)}),
    ), bounds.outboundBytes);
    return {commandSchema: commandSchema as s.Schema<WireCommand>, replySchema: replySchema as s.Schema<WireReply>};
}
export interface ValidationContext {capabilities: readonly string[]; provider: HotelSource; now: number; operationDeadline: number; owner: OperationOwner; lane: 'ordinary' | 'credential'; lease: 'site-sequence' | 'exclusive-auth'}
export type Validation = {ok: true; deadline: number} | {ok: false; code: ErrorCode};
export interface ResolvedLimits {timeoutMs: number; maxOutputBytes: number; maxNodes: number; maxRows: number; maxDomBytes: number; maxBodyBytes: number | null; pollMs: number}
/** The command's absolute end: the operation deadline is fixed at admission, never renewed. */
export function deadlineWithin(now: number, operationDeadline: number, requestDeadline: number, timeoutMs: number, maximumMs: number): number | null {
    if (![now, operationDeadline, requestDeadline, timeoutMs].every(Number.isSafeInteger) || now < 0 || timeoutMs < 1 || timeoutMs > maximumMs) return null;
    const end = Math.min(operationDeadline, requestDeadline, now + timeoutMs); return end > now ? end : null;
}
/** A non-cryptographic 64-bit digest (two FNV-1a lanes, plus the length) of a value's JSON. The
 * session keeps it instead of a payload copy (a repeated request ID's command fingerprint). */
export function jsonDigest(value: unknown): string {
    const text = JSON.stringify(value) ?? '';
    let a = 0x811c9dc5, b = 0x01000193 ^ 0x9e3779b9;
    for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 15); }
    return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0') + text.length.toString(16);
}
export const observationDigest = jsonDigest;
export function resultEvidenceValid(value: {complete: boolean; limit: string | null}): boolean { return value.complete === (value.limit === null); }

/** What the transport needs of the method table it serves: the session and the Node host validate
 * every command and reply with it. The new build serves `coreContract`; the harness's client to the
 * incumbent build uses its compatibility set, which includes these same `operation.*` methods. */
/** A captured-result policy, opaque to the transport: the session keeps it by its result handle
 * and hands it back to the set's `replyMatchesCommand`. */
export interface CapturedPolicy {result: Handle; observation?: unknown; observationDigest?: string}
export interface ContractSet {
    readonly inputSchemas: Readonly<Record<string, s.Schema<unknown>>>;
    readonly outputSchemas: Readonly<Record<string, s.Schema<unknown>>>;
    readonly methods: Readonly<Record<string, MethodPolicy>>;
    /** Every method capability and extended capability of this set. */
    readonly capabilities: readonly string[];
    readonly commandSchema: s.Schema<WireCommand>;
    readonly replySchema: s.Schema<WireReply>;
    validateCommand(value: unknown, context: ValidationContext): Validation;
    validReply(value: unknown): boolean;
    /** `capture`: the captured-result policy of the originating command, if it has one. */
    replyMatchesCommand(value: unknown, command: WireCommand, capture?: CapturedPolicy): boolean;
    resolveLimits(command: WireCommand): ResolvedLimits;
    resolveDeadline(method: string, now: number, operationDeadline: number, requestDeadline: number, timeoutMs?: number, maximumMs?: number): number | null;
}

// ---------- the core set ----------
const core = envelopeSchemas(Object.keys(operationInputSchemas) as OperationMethod[]);
const corePolicy = (method: string): MethodPolicy => operationMethods[method as OperationMethod];
function coreValidReply(value: unknown): boolean {
    if (!core.replySchema.check(value)) return false;
    if (value.ok && value.cleanupObservation !== undefined) {
        if (value.cleanupObservation.tabs !== undefined && value.cleanupObservation.cleanup !== 'tabs-unconfirmed') return false;
        if (!['operation.close', 'operation.cancel'].includes(value.method) || !operationOutputSchemas[value.method as OperationMethod].check(value.result) ||
            (value.cleanupObservation.cleanup === 'complete') !== ((value.result as {cleanup?: unknown}).cleanup === 'complete')) return false;
    }
    return value.observation === undefined && (!value.ok || operationOutputSchemas[value.method as OperationMethod].check(value.result) && s.jsonBytes(value) <= corePolicy(value.method).maxOutputBytes);
}
function coreResolveLimits(command: WireCommand): ResolvedLimits {
    const policy = corePolicy(command.method);
    return {timeoutMs: Math.min(command.timeoutMs ?? policy.defaultTimeoutMs, policy.maxTimeoutMs), maxOutputBytes: policy.maxOutputBytes, maxNodes: bounds.domDefaultNodes, maxRows: bounds.documentRows,
        maxDomBytes: bounds.domExportBytes, maxBodyBytes: null, pollMs: bounds.pollDefaultMs};
}
function coreResolveDeadline(method: string, now: number, operationDeadline: number, requestDeadline: number, timeoutMs = corePolicy(method).defaultTimeoutMs, maximumMs = corePolicy(method).maxTimeoutMs): number | null {
    return deadlineWithin(now, operationDeadline, requestDeadline, timeoutMs, maximumMs);
}
/** The new build's set: the session's `operation.*` methods and the cleanup observations. */
export const coreContract: ContractSet = {
    inputSchemas: operationInputSchemas, outputSchemas: operationOutputSchemas, methods: operationMethods,
    capabilities: [...Object.values(operationMethods).map(policy => policy.capability), cleanupObservationCapability, cleanupTabsObservationCapability],
    commandSchema: core.commandSchema, replySchema: core.replySchema,
    validateCommand(value, context) {
        const fail = (code: ErrorCode): Validation => ({ok: false, code});
        if (!core.commandSchema.check(value) || !operationInputSchemas[value.method as OperationMethod].check(value.params)) return fail('invalid-input');
        const policy = corePolicy(value.method), p = value.params as {provider?: unknown};
        if (value.owner.clientId !== context.owner.clientId || value.owner.operationId !== context.owner.operationId || value.owner.epoch !== context.owner.epoch) return fail('ownership-mismatch');
        if (value.timeoutMs !== undefined && value.timeoutMs > policy.maxTimeoutMs) return fail('invalid-input');
        if (!context.capabilities.includes(policy.capability)) return fail('update-required');
        if (policy.lane !== context.lane || policy.lease === 'exclusive-auth' && context.lease !== 'exclusive-auth') return fail('unauthorized-action');
        if (p.provider !== undefined && p.provider !== context.provider) return fail('ownership-mismatch');
        const deadline = coreResolveDeadline(value.method, context.now, context.operationDeadline, value.deadline, coreResolveLimits(value).timeoutMs, policy.maxTimeoutMs);
        return deadline === null ? fail(value.deadline <= context.now || context.operationDeadline <= context.now ? 'timeout' : 'invalid-input') : {ok: true, deadline};
    },
    validReply: coreValidReply,
    replyMatchesCommand(value, command) {
        if (!core.replySchema.check(value) || !coreValidReply(value) || value.requestId !== command.requestId || value.method !== command.method || value.owner.clientId !== command.owner.clientId || value.owner.operationId !== command.owner.operationId || value.owner.epoch !== command.owner.epoch) return false;
        if (!value.ok) return true;
        const result = value.result as {owner?: OperationOwner; deadline?: number};
        if (value.method === 'operation.open' && (result.owner!.clientId !== command.owner.clientId || result.owner!.operationId !== command.owner.operationId || result.owner!.epoch !== command.owner.epoch || result.deadline! > command.deadline)) return false;
        return true;
    },
    resolveLimits: coreResolveLimits,
    resolveDeadline: coreResolveDeadline,
};
