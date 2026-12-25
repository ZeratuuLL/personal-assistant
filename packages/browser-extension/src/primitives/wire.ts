/** browser-primitives v1: the generic, provider-neutral command vocabulary shared by the
 * flight transport and the hotel connector (g0-contract.md). The extension passes
 * information, actions and events only; every selector, sequence, success test, request
 * shape and page interpretation comes from local code. Nothing here names a source.
 *
 * Frames: a command `{v:1, id, grant?, actionId?, command, params, timeoutMs}` and a reply
 * `{v:1, id, ok, result | error, meta}`. Each transport wraps these frames in its own
 * authenticated envelope (flight kind `primitive`, connector method `primitive`). */
import * as s from '../hotel/connector/schema.js';

export const primitiveProtocol = 1 as const;
export const primitiveCapability = 'browser-primitives.v1' as const;
/** Advertised by a build whose executor answers `network.finalize`: a hotel discovery's
 * `connector.capabilities` (and the connector's offered set) carry it. */
export const observerFinalizeCapability = 'browser-primitives.observer-finalize.v1' as const;
/** v1.2: the `attribute` action, `events` of `credential.prepare`, and `credential.clear`. A hotel
 * connector ends the connection on a frame it does not know, so a hotel caller sends one only where this
 * is advertised. A flight lane does not advertise it (an installed harness accepts only today's exact
 * list): an older one answers the unknown action `invalid-input`, which no refusal of it uses. */
export const primitiveV12Capability = 'browser-primitives.v1.2' as const;

export const primitiveLimits = {
    commandBytes: 64 * 1024,
    /** Encoded reply frame, envelope included, per transport (the transport passes its own). */
    flightReplyBytes: 1_000_000, connectorReplyBytes: 4 * 1024 * 1024,
    /** Transport envelope allowance subtracted from a frame bound before a reply is measured. */
    envelopeBytes: 16 * 1024,
    readRows: 500, textPerRow: 8192, readNodes: 24000, readReplyBytes: 512 * 1024,
    pathSteps: 16, selectorLength: 1024, attributeNames: 16,
    bodyBytes: 4 * 1024 * 1024, chunkChars: 900_000, requestBodyBytes: 64 * 1024,
    batchSteps: 32, batchRegisters: 16, markNames: 32,
    handlesPerGrant: 2048, observersPerGrant: 8, recordsPerObserver: 64,
    pageValueBytes: 256 * 1024, pageValueDepth: 6, pageValueEntries: 2000,
    inflightPerGrant: 8, grantsPerLane: 8, tabsPerGrant: 4, eventsBuffered: 64,
    commandTimeoutMs: 30_000, grantMaxMs: 3_600_000, credentialWaitMs: 2000,
} as const;

export const commandClasses = ['tab', 'read', 'act', 'observe', 'request', 'credential'] as const;
export type CommandClass = typeof commandClasses[number];
export const placements = ['inactive-tab', 'own-window'] as const;
export type Placement = typeof placements[number];
/** The whole life of every `focus: 'emulated'` tab of one grant, from before Chrome creates it to
 * its confirmed removal. Counts are tabs, except `childFront`. A tab was never in front only when
 * `complete` is true, `created` equals `removed` and the other five are 0. */
export interface HiddenSummary {
    /** Tabs Chrome created, including one whose emulation then failed. */
    created: number;
    /** Tabs whose removal was confirmed. */
    removed: number;
    /** Tabs that were their window's active tab at any time. */
    front: number;
    /** Tabs shown with `tab.present`. */
    presented: number;
    /** Tabs whose debugger ended for any reason but the tab closing (Cancel on Chrome's bar). */
    detached: number;
    /** Tabs Chrome swapped for another tab ID. */
    replaced: number;
    /** Tabs opened by an emulated tab that were active at creation or later. */
    childFront: number;
    /** False when the record has a hole: a creation that returned no tab, no creation-time `active`
     * flag, or a tab opened by an emulated tab still open as the grant ends. */
    complete: boolean;
}

export const errorCodes = ['invalid-input', 'unauthorized-origin', 'unauthorized-action', 'wrong-lane', 'document-changed', 'stale-handle',
    'replay-refused', 'effect-unknown', 'oversized', 'timeout', 'cancelled', 'policy-invalid', 'tab-gone', 'redirect-refused',
    'network-error', 'limit', 'epoch-lost', 'grant-unknown', 'internal-error', 'binding-absent', 'binding-refused'] as const;
/** Pre-install coverage of an observer (A2), evidence of a miss only: `missed` when a matching
 * fetch or XHR started before the recorder was in place, `unknown` when the resource timing
 * buffer is full or unreadable, otherwise `unobserved` (never "complete": a request in flight
 * at install is not in the timing buffer yet). */
export type Coverage = 'missed' | 'unobserved' | 'unknown';
export type VisibilityState = 'visible' | 'hidden' | 'prerender' | 'unknown';
export type PrimitiveErrorCode = typeof errorCodes[number];
/** `epoch-lost`: the extension's service worker restarted or the connection's session ended.
 * Every grant of the old epoch is dead. Local code reports it as a connection loss, never as a
 * provider failure. */
export const connectionLossCodes: readonly PrimitiveErrorCode[] = ['epoch-lost'];
export type Effect = 'none' | 'unknown';

// ---------- selectors and reads ----------
/** A selector path: CSS steps; `'shadow'` enters the open shadow root of every current match;
 * `'parent'`, `'host'` (a shadow root's host) and `{closest}` move to ancestors. Queries never
 * cross into other documents (sub-frames). */
export type PathStep = {css: string} | 'shadow' | 'parent' | 'host' | {closest: string};
export type SelectorPath = readonly PathStep[];
export const readFields = ['text', 'attributes', 'props', 'node', 'tag', 'visible', 'rect', 'focus'] as const;
export type ReadField = typeof readFields[number];
export const propNames = ['value', 'checked', 'disabled', 'readOnly', 'type', 'valid', 'selected', 'open'] as const;
export type PropName = typeof propNames[number];
/** What a digest read hashes: exactly the value local code selects. */
export type DigestSource = 'text' | 'ownText' | 'value' | {attribute: string};
export interface DigestSpec {salt: string; of: DigestSource; require?: IdentityRequirement}
export interface ReadRow {
    node?: string; tag?: string; text?: string | null; redacted?: true; digest?: string | null; shape?: IdentityShape;
    attributes?: {name: string; value: string | null}[];
    props?: Partial<Record<PropName, string | boolean | null>>;
    visible?: boolean; rect?: {x: number; y: number; w: number; h: number};
    focus?: {document: boolean; active: boolean};
}
export interface ReadResult {rows: ReadRow[]; total: number; visited: number; complete: boolean}
/** `content` (default, v1): collapsed `textContent`. `slotted`: slot-assigned nodes flattened,
 * parts joined with a space (legacy slotText). `rendered`: `innerText` of HTML elements. */
export type TextMode = 'content' | 'slotted' | 'rendered';

// ---------- actions and batches ----------
export const fieldEvents = ['input', 'change', 'blur', 'focusout'] as const;
export type FieldEvent = typeof fieldEvents[number];
/** The attributes no caller sets: they run script or name an address the page would load, open or send
 * to, which could take a credential elsewhere. A refusal list, so that another plain attribute needs no
 * new extension. It covers HTML's own script and address attributes, not the SVG presentation attributes
 * that may hold a `url(...)` (`fill`, `filter`, `mask`). */
export const attributeRefused = (name: string): boolean =>
    /^on|action|href|src|^(?:background|cite|codebase|content|data|http-equiv|manifest|ping|poster|style)$/i.test(name);
export type Action =
    | {kind: 'click'}
    /** Pointer and mouse sequence at the node's centre (bubbling, composed, cancelable, button 0);
     * `until: 'mousedown'` stops after mousedown. */
    | {kind: 'press'; until?: 'mousedown'}
    | {kind: 'type'; value: string; mode: 'native-set' | 'keys'; focus?: boolean; events?: ('input' | 'change')[]}
    | {kind: 'key'; key: string}
    | {kind: 'scroll'; block: 'start' | 'center' | 'end'}
    | {kind: 'focus'}
    | {kind: 'dispatch'; event: FieldEvent}
    /** Sets one attribute. `unauthorized-action` for a name `attributeRefused` names, and on a
     * credential field. */
    | {kind: 'attribute'; name: string; value: string};
export interface ActResult {performed: boolean; urlChanged: boolean}
export type BatchStep =
    | {op: 'find'; path: SelectorPath; root?: string; into: string; limit?: number}
    | {op: 'expect'; reg: string; label: string; count?: number; attr?: {name: string; equals?: string; present?: boolean};
        prop?: {name: PropName; equals: string | boolean}; focus?: {document?: boolean; active?: boolean}; visible?: boolean; sameAs?: string}
    | {op: 'read'; reg: string; fields: ReadField[]; attributes?: string[]; props?: PropName[]; text?: TextMode}
    | {op: 'act'; reg: string; action: Action}
    | {op: 'mark.set'; name: string; reg: string; value?: string}
    | {op: 'mark.get'; name: string; into: string};
export type BatchStepResult =
    | {op: 'find'; count: number}
    | {op: 'expect'; ok: true}
    | {op: 'read'; rows: ReadRow[]}
    | {op: 'act'; performed: boolean; urlChanged: boolean}
    | {op: 'mark.set'; ok: true}
    | {op: 'mark.get'; present: boolean; connected: boolean; value: string | null};
export interface BatchResult {results: BatchStepResult[]; stoppedAt: number | null; label: string | null; effects: number}

// ---------- network ----------
/** `withheld`: a rule declaring `drop` could not redact this body (malformed, truncated or
 * ambiguous), so no chunk is exported. `redaction`: properties dropped and table entries pruned. */
export interface NetworkRecord {record: number; status: number; mime: string; method: string; path: string; bodyChars: number;
    export: 'body' | 'status' | 'sealed'; offset: number; chunk: string | null; complete: boolean; truncated: boolean;
    withheld?: true; redaction?: {dropped: number; pruned: number}}
/** A classify result kind; `true`/`false` only for fields the policy marks boolean. */
export type ValueKind = 'absent' | 'null' | 'true' | 'false' | 'boolean' | 'number' | 'string-empty' | 'string' | 'object' | 'array';
export type IdentityShape = 'absent' | 'invalid' | 'valid' | 'conflict';
export interface IdentityRequirement {minLength: number; maxLength: number; charset: 'digits' | 'alnum' | 'printable'}

// ---------- credentials (ordinary-lane preparation only) ----------
/** At least one of `username` and `password`; username alone is an identifier-only step. */
export interface CredentialTargets {username?: string; password?: string; submit?: string}
export interface TargetFacts {tag: string; type: string; autocomplete: string; inForm: boolean}
/** `password: null` marks an identifier-only step; the form-action origin and the username
 * field-type facts are then what the signed worker checks (R9). */
export type FormMethod = 'get' | 'post' | 'dialog';
export interface CredentialFacts {
    origin: string; top: boolean; world: 'ISOLATED' | 'MAIN'; mode: 'native-set' | 'keys'; submit: 'click' | 'none';
    username: TargetFacts | null; password: TargetFacts | null; submitTarget: (TargetFacts & {sameForm: boolean}) | null;
    form: {present: boolean; actionOrigin: string | null; method: string; target: string; baseOrigin: string};
    /** The origin a submission would reach: submitter formaction, else form action, else the document. */
    destination: string;
    check: {target: 'username' | 'password'; ownKeyPrefix: string; path: string[]} | null;
}

// ---------- events and spans ----------
/** `tab.replaced`: Chrome swapped the owned tab (prerender or instant swap); the handle now
 * names the new tab and its documents are retired. */
/** Child-tab ancestry, raw and value-free (no decision is made here): `child-created` when a tab
 * opens whose opener is an owned tab of a live grant (`tab` names that opener); `child-removed`
 * when that child closes while the grant is live; `open-at-grant-end` for each child still open
 * when the grant ends, with `handoff: true` only when, as the grant ends, its opener is still open
 * and was presented to the user (`tab.present`); every other child is plain `open-at-grant-end`.
 * `child` is a random per-run token, never Chrome's tab id or any URL. */
export interface PrimitiveEvent {grant: string; kind: 'tab.updated' | 'tab.removed' | 'tab.activated' | 'tab.replaced' | 'child-created' | 'child-removed' | 'open-at-grant-end'; tab: string;
    status?: 'loading' | 'complete' | 'other'; urlChanged?: boolean; lane?: string; child?: string; handoff?: true; dropped: number}
/** Extension-side admission spans are T1's `ExtensionAdmissionEvent` (grant, release,
 * wait-start, wait-end; each with a value-free lane slug and `at`). The harness relays them with
 * `traceRelayed`. Type-only import: nothing of request-trace.ts enters the extension bundle. */
export type {ExtensionAdmissionEvent} from '../../../domain_api/request-trace.js';
/** The client surface, types only (item 14): provider code imports these from here, never
 * client.ts. A failure is matched on `error.code`. */
export type {PrimitiveClient, PrimitiveGrant, PrimitiveError, CallOptions, GrantCommand} from './client.js';

// ---------- the command table ----------
type Id = string;
export interface CommandParams {
    'grant.open': {classes: CommandClass[]; ttlMs: number};
    'grant.close': Record<string, never>;
    /** `focus: 'emulated'` (needs `inactive-tab`): the tab opens on about:blank, gets Chrome's focus
     * emulation, then navigates, so it draws while hidden. It never falls back to a new window. */
    'tab.create': {url: string; placement: Placement; focus?: 'emulated'};
    'tab.navigate': {tab: Id; url: string};
    'tab.state': {tab: Id};
    'tab.present': {tab: Id};
    'tab.close': {tab: Id};
    'document.bind': {tab: Id};
    /** Lease transfer (R8): the tab leaves the grant into the H1 lease store, bound to the
     * installation, the saved profile (an opaque 32-hex key) and this lease. */
    'tab.retain': {tab: Id; purpose: string; profile: Id};
    'tab.adopt': {resource: Id; purpose: string; profile: Id};
    'dom.read': {document: Id; root?: Id; path: SelectorPath; fields: ReadField[]; attributes?: string[]; props?: PropName[]; digest?: DigestSpec; text?: TextMode; limit?: number; maxText?: number; maxNodes?: number};
    'dom.act': {document: Id; node: Id; action: Action};
    'dom.batch': {document: Id; steps: BatchStep[]};
    'page.value': {document: Id; path: string[]};
    'props.probe': {document: Id; node: Id; ownKeyPrefix: string; path: string[]; report: 'type' | 'equals-native-value'};
    'network.observe': {document: Id; rule: string; maxRecords?: number; ms: number};
    'network.read': {observer: Id; record?: number; offset?: number; maxChars?: number};
    /** `field`: a digest field the rule declares (R3); the salt is the caller's proof salt. */
    'network.digest': {observer: Id; record: number; field: string; salt: string; require: IdentityRequirement};
    'network.classify': {observer: Id; record: number; fields: string[]};
    'network.stop': {observer: Id};
    /** Count-only finalization of an observer on its owned `tab`: answered once, also after a
     * same-document URL change retired the observer's document, while the tab still holds the
     * observer's Chrome document and origin; the recorder then stops and the handle is spent. */
    'network.finalize': {observer: Id; tab: Id};
    'request.send': {document: Id; rule: string; url: string; method: string; headers?: Record<string, string>; body?: string; maxBodyBytes?: number};
    /** `check`: an optional pre-submit `props.probe` equality check (`different` refuses the
     * submission); it enters the facts the signed worker authorizes. */
    'credential.prepare': {document: Id; targets: CredentialTargets; mode: 'native-set' | 'keys'; submit: 'click' | 'none'; world: 'ISOLATED' | 'MAIN';
        /** What the fill fires on each field after its value is set, in this order; default input, change. In
         * `keys` mode `input` follows every character instead. Not part of the facts. */
        events?: FieldEvent[];
        check?: {target: 'username' | 'password'; ownKeyPrefix: string; path: string[]}};
    /** Empties fields this grant named to `credential.prepare` on this very document handle, silently,
     * before or after the fill. An action: it needs its own `actionId` and is refused after an unknown
     * outcome. The automatic clearing of an unsubmitted fill stays. */
    'credential.clear': {document: Id; nodes: Id[]};
}
export interface CommandResults {
    'grant.open': {grant: Id; deadline: number; policyDigest: string; epoch: string};
    /** `hidden` is present when the grant asked for an emulated tab. */
    'grant.close': {cleanup: 'confirmed' | 'unconfirmed'; hidden?: HiddenSummary};
    'tab.create': {tab: Id};
    'tab.navigate': Record<string, never>;
    /** `visibilityState` is the top document's own value, read through the bind probe on a policy page;
     * `unknown` when it cannot be read (no policy page, frozen, discarded, mid-navigation, or slow). */
    'tab.state': {status: 'loading' | 'complete' | 'unloaded' | 'other'; pending: boolean; page: 'policy' | 'blank' | 'error' | 'other' | 'none'; href: string | null; frozen: boolean | null; discarded: boolean | null;
        visibilityState?: VisibilityState};
    'tab.present': Record<string, never>;
    'tab.close': {confirmed: boolean};
    /** `responseStatus`: the navigation timing entry's status; null when unavailable. Evidence of
     * navigation only, never of authentication. */
    'document.bind': {document: Id; origin: string; readyState: 'loading' | 'interactive' | 'complete'; responseStatus?: number | null};
    'tab.retain': {resource: Id};
    /** `sameDocument`: the retained document is still current; otherwise bind afresh and prove the
     * session again before reuse. */
    'tab.adopt': {tab: Id; sameDocument: boolean};
    'dom.read': ReadResult;
    'dom.act': ActResult;
    'dom.batch': BatchResult;
    'page.value': {value: unknown; complete: boolean};
    'props.probe': {result: string};
    'network.observe': {observer: Id; expiresAt: number; coverage?: Coverage};
    /** `saturated`: matching responses not recorded because the observer was full. */
    'network.read': {records: NetworkRecord[]; active: boolean; saturated?: number; coverage?: Coverage};
    'network.digest': {digest: string | null; shape: IdentityShape};
    'network.classify': {status: number; fields: Record<string, ValueKind[]>};
    'network.stop': Record<string, never>;
    /** The recorder's own counts: matching responses recorded, those whose body read finished,
     * and those not recorded because the observer was full. */
    'network.finalize': {count: number; complete: number; saturated: number; coverage: Coverage};
    /** `observer` reads later chunks (`network.read`) or digests (`network.digest`) of this response. */
    'request.send': NetworkRecord & {observer: Id; headers?: Record<string, string | null>};
    /** `submitMethod`: how the browser itself would send the submit target's form, by its own rule (the
     * button's formmethod, else the form's method, else GET); null without such a form. The fill holds the
     * page to it up to the click. Outside the facts, whose exact shape the signed worker checks; absent
     * from an older extension. The caller judges it. */
    'credential.prepare': {targets: Id; facts: CredentialFacts; factsDigest: string; submitMethod?: FormMethod | null};
    'credential.clear': {cleared: true};
}
export type CommandName = keyof CommandParams;
export const commandNames = ['grant.open', 'grant.close', 'tab.create', 'tab.navigate', 'tab.state', 'tab.present', 'tab.close', 'document.bind',
    'tab.retain', 'tab.adopt', 'dom.read', 'dom.act', 'dom.batch', 'page.value', 'props.probe', 'network.observe', 'network.read', 'network.digest',
    'network.classify', 'network.stop', 'network.finalize', 'request.send', 'credential.prepare', 'credential.clear'] as const satisfies readonly CommandName[];
/** The class a command needs; `null` for the grant lifecycle itself. `dom.batch` needs `act`
 * only when it contains an `act` step (read-only batches need `read`). */
export const commandClass: Record<CommandName, CommandClass | null> = {
    'grant.open': null, 'grant.close': null, 'tab.create': 'tab', 'tab.navigate': 'tab', 'tab.state': 'tab', 'tab.present': 'tab', 'tab.close': 'tab',
    'tab.retain': 'tab', 'tab.adopt': 'tab', 'document.bind': 'read', 'dom.read': 'read', 'dom.act': 'act', 'dom.batch': 'read', 'page.value': 'read', 'props.probe': 'read',
    'network.observe': 'observe', 'network.read': 'observe', 'network.digest': 'observe', 'network.classify': 'observe', 'network.stop': 'observe', 'network.finalize': 'observe',
    'request.send': 'request', 'credential.prepare': 'credential', 'credential.clear': 'credential',
};
/** Commands that may change what the browser or the provider shows: they need a single-use
 * `actionId`, and an uncertain outcome fences every later effect of the grant. */
export function commandActs(command: CommandName, params: unknown): boolean {
    if (command === 'dom.batch') return ((params as CommandParams['dom.batch']).steps ?? []).some(step => step.op === 'act');
    if (command === 'request.send') return (params as CommandParams['request.send']).method !== 'GET';
    return command === 'tab.create' || command === 'tab.navigate' || command === 'tab.present' || command === 'dom.act' || command === 'credential.clear' || command === 'tab.retain' || command === 'tab.adopt';
}

export interface CommandFrame<C extends CommandName = CommandName> {v: 1; id: Id; grant?: Id; actionId?: Id; command: C; params: CommandParams[C]; timeoutMs: number}
export interface ReplyMeta {queuedMs: number; execMs: number; effect: 'none' | 'performed' | 'unknown'; bytes: number; policyDigest: string}
export type ReplyFrame<C extends CommandName = CommandName> =
    | {v: 1; id: Id; command: C; ok: true; result: CommandResults[C]; meta: ReplyMeta}
    | {v: 1; id: Id; command: C; ok: false; error: {code: PrimitiveErrorCode; effect: Effect}; meta: ReplyMeta};

// ---------- validation ----------
export const utf8Bytes = (text: string): number => new TextEncoder().encode(text).byteLength;
export const frameBytes = (value: unknown): number => s.jsonBytes(value);
const id = s.id, hex64 = s.digest;
const https = s.schema<string>(v => {
    if (typeof v !== 'string' || !v || v.length > 8192 || /[\x00-\x20\x7f]/.test(v)) return false;
    try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password; } catch { return false; }
});
const css = s.schema<string>(v => typeof v === 'string' && v.length >= 1 && v.length <= primitiveLimits.selectorLength && !/[\x00-\x1f\x7f]/.test(v));
const pathStep = s.union(s.object({css}), s.literal('shadow'), s.literal('parent'), s.literal('host'), s.object({closest: css}));
const path = s.array(pathStep, primitiveLimits.pathSteps, 1);
const attrName = s.text(64, 1, /^[A-Za-z_:][A-Za-z0-9_:.-]*$/);
const reg = s.text(32, 1, /^[a-z][a-z0-9-]*$/);
const label = s.text(64, 1, /^[a-z][a-z0-9.-]*$/);
const key = s.text(64, 1, /^[A-Za-z0-9_$.-]+$/);
const fields = s.array(s.enumeration(readFields), readFields.length, 1);
const props = s.array(s.enumeration(propNames), propNames.length);
const digestSource = s.union(s.literal('text'), s.literal('ownText'), s.literal('value'), s.object({attribute: attrName}));
const textMode = s.optional(s.enumeration(['content', 'slotted', 'rendered']));
const action = s.union(
    s.object({kind: s.literal('click')}),
    s.object({kind: s.literal('press'), until: s.optional(s.literal('mousedown'))}),
    s.object({kind: s.literal('type'), value: s.text(4096), mode: s.enumeration(['native-set', 'keys']), focus: s.optional(s.boolean), events: s.optional(s.array(s.enumeration(['input', 'change']), 2))}),
    s.object({kind: s.literal('key'), key: s.text(32, 1, /^[A-Za-z0-9 ]+$/)}),
    s.object({kind: s.literal('scroll'), block: s.enumeration(['start', 'center', 'end'])}),
    s.object({kind: s.literal('focus')}),
    s.object({kind: s.literal('dispatch'), event: s.enumeration(fieldEvents)}),
    s.object({kind: s.literal('attribute'), name: attrName, value: s.text(1024)}));
const step = s.union(
    s.object({op: s.literal('find'), path, root: s.optional(s.union(id, reg)), into: reg, limit: s.optional(s.integer(1, primitiveLimits.readRows))}),
    s.object({op: s.literal('expect'), reg, label, count: s.optional(s.integer(0, primitiveLimits.readRows)),
        attr: s.optional(s.object({name: attrName, equals: s.optional(s.text(1024)), present: s.optional(s.boolean)})),
        prop: s.optional(s.object({name: s.enumeration(propNames), equals: s.union(s.text(1024), s.boolean)})),
        focus: s.optional(s.object({document: s.optional(s.boolean), active: s.optional(s.boolean)})), visible: s.optional(s.boolean), sameAs: s.optional(reg)}),
    s.object({op: s.literal('read'), reg, fields, attributes: s.optional(s.array(attrName, primitiveLimits.attributeNames)), props: s.optional(props), text: textMode}),
    s.object({op: s.literal('act'), reg, action}),
    s.object({op: s.literal('mark.set'), name: reg, reg, value: s.optional(s.text(1024))}),
    s.object({op: s.literal('mark.get'), name: reg, into: reg}));
const purpose = s.text(32, 1, /^[a-z][a-z0-9-]*$/);
const identityRequirement = s.object({minLength: s.integer(1, 256), maxLength: s.integer(1, 256), charset: s.enumeration(['digits', 'alnum', 'printable'])});
const headerName = s.text(64, 1, /^[a-z0-9-]+$/);
const headers = s.schema<Record<string, string>>(v => s.record(v) && Object.keys(v).length <= 16 && Object.entries(v).every(([k, x]) => headerName.check(k) && typeof x === 'string' && x.length <= 2048 && !/[\r\n\x00]/.test(x)));
const credentialTargets = s.object({username: s.optional(id), password: s.optional(id), submit: s.optional(id)});
export const paramSchemas: {[C in CommandName]: s.Schema<unknown>} = {
    'grant.open': s.object({classes: s.array(s.enumeration(commandClasses), commandClasses.length, 1), ttlMs: s.integer(1, primitiveLimits.grantMaxMs)}),
    'grant.close': s.object({}),
    'tab.create': s.union(s.object({url: https, placement: s.enumeration(placements)}),
        s.object({url: https, placement: s.literal('inactive-tab'), focus: s.literal('emulated')})),
    'tab.navigate': s.object({tab: id, url: https}),
    'tab.state': s.object({tab: id}), 'tab.present': s.object({tab: id}), 'tab.close': s.object({tab: id}), 'document.bind': s.object({tab: id}),
    'tab.retain': s.object({tab: id, purpose, profile: id}), 'tab.adopt': s.object({resource: id, purpose, profile: id}),
    'dom.read': s.object({document: id, root: s.optional(id), path, fields, attributes: s.optional(s.array(attrName, primitiveLimits.attributeNames)), props: s.optional(props),
        digest: s.optional(s.object({salt: hex64, of: digestSource, require: s.optional(identityRequirement)})), text: textMode, limit: s.optional(s.integer(1, primitiveLimits.readRows)),
        maxText: s.optional(s.integer(1, primitiveLimits.textPerRow)), maxNodes: s.optional(s.integer(1, primitiveLimits.readNodes))}),
    'dom.act': s.object({document: id, node: id, action}),
    'dom.batch': s.object({document: id, steps: s.array(step, primitiveLimits.batchSteps, 1)}),
    'page.value': s.object({document: id, path: s.array(key, 8, 1)}),
    'props.probe': s.object({document: id, node: id, ownKeyPrefix: s.text(64, 1, /^[A-Za-z0-9_$]+$/), path: s.array(key, 8), report: s.enumeration(['type', 'equals-native-value'])}),
    'network.observe': s.object({document: id, rule: label, maxRecords: s.optional(s.integer(1, primitiveLimits.recordsPerObserver)), ms: s.integer(1, 600_000)}),
    'network.read': s.object({observer: id, record: s.optional(s.integer(0, 10_000)), offset: s.optional(s.integer(0, primitiveLimits.bodyBytes)), maxChars: s.optional(s.integer(1, primitiveLimits.chunkChars))}),
    'network.digest': s.object({observer: id, record: s.integer(0, 10_000), field: label, salt: hex64, require: identityRequirement}),
    'network.classify': s.object({observer: id, record: s.integer(0, 10_000), fields: s.array(label, 16, 1)}),
    'network.stop': s.object({observer: id}),
    'network.finalize': s.object({observer: id, tab: id}),
    'request.send': s.object({document: id, rule: label, url: https, method: s.enumeration(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']), headers: s.optional(headers),
        body: s.optional(s.schema<string>(v => typeof v === 'string' && utf8Bytes(v) <= primitiveLimits.requestBodyBytes)), maxBodyBytes: s.optional(s.integer(1, primitiveLimits.bodyBytes))}),
    'credential.prepare': s.object({document: id, targets: s.schema<CredentialTargets>(v => credentialTargets.check(v) && ((v as CredentialTargets).username !== undefined || (v as CredentialTargets).password !== undefined)), mode: s.enumeration(['native-set', 'keys']),
        submit: s.enumeration(['click', 'none']), world: s.enumeration(['ISOLATED', 'MAIN']), events: s.optional(s.array(s.enumeration(fieldEvents), fieldEvents.length)),
        check: s.optional(s.object({target: s.enumeration(['username', 'password']), ownKeyPrefix: s.text(64, 1, /^[A-Za-z0-9_$]+$/), path: s.array(key, 8)}))}),
    'credential.clear': s.object({document: id, nodes: s.array(id, 2, 1)}),
};
export const commandFrameSchema = s.bounded(s.object({v: s.literal(1), id, grant: s.optional(id), actionId: s.optional(id), command: s.enumeration(commandNames),
    params: s.schema<unknown>(() => true), timeoutMs: s.integer(1, primitiveLimits.commandTimeoutMs)}), primitiveLimits.commandBytes);
/** The extension's guard: shape, size and parameters, before any browser step. */
export function parseCommand(value: unknown): CommandFrame | undefined {
    if (!commandFrameSchema.check(value) || !paramSchemas[value.command].check(value.params)) return undefined;
    if (value.command === 'grant.open' ? value.grant !== undefined : value.grant === undefined) return undefined;
    if (commandActs(value.command, value.params) !== (value.actionId !== undefined)) return undefined;
    return value as CommandFrame;
}
const metaSchema = s.object({queuedMs: s.integer(0, 3_600_000), execMs: s.integer(0, 3_600_000), effect: s.enumeration(['none', 'performed', 'unknown']), bytes: s.integer(0, 64 * 1024 * 1024), policyDigest: s.text(64)});
const replySchema = s.union(
    s.object({v: s.literal(1), id, command: s.enumeration(commandNames), ok: s.literal(true), result: s.schema<unknown>(v => v !== undefined), meta: metaSchema}),
    s.object({v: s.literal(1), id, command: s.enumeration(commandNames), ok: s.literal(false), error: s.object({code: s.enumeration(errorCodes), effect: s.enumeration(['none', 'unknown'])}), meta: metaSchema}));
/** The client's guard: the reply answers this exact command and fits the encoded frame bound. */
export function validReply(value: unknown, command: CommandFrame, maxReplyBytes: number): value is ReplyFrame {
    return replySchema.check(value) && value.id === command.id && value.command === command.command && frameBytes(value) <= maxReplyBytes;
}
