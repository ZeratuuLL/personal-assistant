import {errorCodes, methods, type Method} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {publicEvidenceValue} from '../../../../browser-extension/src/hotel/connector/policy-schema.js';
import {hiltonEndpointPath} from '../../../../browser-extension/src/hotel/connector/registry/hilton.js';
import {hotelAccountStages, type HotelAccountStage} from '../../../../browser-extension/src/hotel/protocol.js';
import {HotelError} from '../../errors.js';

// Value-free step labels for the Hilton account proof (B1). The grammar is closed:
// phase, method, error-code, account-stage and document-class enums plus one bounded
// count. Never a member number, guest id, cookie, token, query or URL.
//
// A proof is `initial` (the first proof of an operation), `reproof` (after a human
// sign-in, a saved-credential submission or consent) or `final` (after the account
// resources were settled once: the proof that follows the original work).
export const hiltonProofKinds = ['initial', 'reproof', 'final'] as const;
const proofPhases = ['tab-create', 'tab-navigate', 'tab-ready', 'session-read', 'native-read', 'login-sample', 'false-sample', 'document-sample', 'pause', 'expired'] as const;
const otherPhases = ['human-tab', 'human-wait', 'credential-form', 'credential-submitted', 'consent', 'cleanup', 'post-proof'] as const;
type ProofPhase = typeof proofPhases[number];
type OtherPhase = typeof otherPhases[number];
export const hiltonAccountPhases = [...hiltonProofKinds.flatMap(kind => proofPhases.map(phase => `${kind}-${phase}` as const)), ...otherPhases] as const;
export type HiltonAccountPhase = typeof hiltonAccountPhases[number];
/** What the driver last saw of the tab it reads: Chrome's ready state with a document, `none`
 * (a tab result without a document) or `replaced` (a different document than the one read). */
export const hiltonDocumentClasses = ['none', 'loading', 'interactive', 'complete', 'unavailable', 'replaced'] as const;
export type HiltonDocumentClass = typeof hiltonDocumentClasses[number];
/** Inspections in one proof; the count saturates. */
export const hiltonPollCap = 99;
type ErrorCode = typeof errorCodes[number];
const inList = <T extends readonly string[]>(list: T, value: unknown): value is T[number] => typeof value === 'string' && (list as readonly string[]).includes(value);
const prefix = 'hilton-account-';

/** How far one Hilton account run got. The driver records into it; the entrypoint reads it once on failure. */
export class HiltonAccountTrace {
    phase?: HiltonAccountPhase;
    method?: Method;
    code?: ErrorCode;
    stage?: HotelAccountStage;
    document?: HiltonDocumentClass;
    polls = 0;
    /** The latest configuration read, labelled with the proof phase it was taken in. Kept across
     * proofs (one sample, replaced by each newer read) and never part of the step. */
    configuration?: HiltonConfigurationSample;
    private proofs = 0;
    private settled = 0;
    beginProof(): void { this.proofs++; this.stage = undefined; this.document = undefined; this.polls = 0; }
    private kind(): typeof hiltonProofKinds[number] { return this.settled > 0 ? 'final' : this.proofs > 1 ? 'reproof' : 'initial'; }
    enter(phase: ProofPhase | OtherPhase): void {
        this.phase = (proofPhases as readonly string[]).includes(phase) ? `${this.kind()}-${phase as ProofPhase}` : phase as OtherPhase;
        // A poll pause and the expiry keep the failed call (method and code) the inspection turned into its pending stage.
        if (phase !== 'pause' && phase !== 'expired') { this.method = undefined; this.code = undefined; }
    }
    /** Cleanup finished: later proofs are final proofs. */
    settledOnce(): void { this.settled++; this.enter('post-proof'); }
    poll(): void { this.polls = Math.min(hiltonPollCap, this.polls + 1); }
    /** The account stage of the last inspection (none for a stageless outcome). */
    inspected(stage: HotelAccountStage | undefined): void { this.stage = inList(hotelAccountStages, stage) ? stage : undefined; }
    /** A connector call in flight; cleared when it succeeds. */
    call(method: Method): void { this.method = method; this.code = undefined; }
    succeeded(method: Method, result: unknown): void {
        if (this.method === method) this.method = undefined;
        if (method.startsWith('tab.') && result && typeof result === 'object' && 'ready' in result) {
            const ready = (result as {ready?: unknown}).ready, document = (result as {document?: unknown}).document;
            this.document = !document ? 'none' : inList(hiltonDocumentClasses, ready) ? ready : undefined;
        }
    }
    failed(error: unknown): void {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (inList(errorCodes, code)) this.code = code;
    }
    replaced(): void { this.document = 'replaced'; }
    /** The step for a failure, optionally with the connector error code and the account stage the error carried. */
    step(code?: string, stage?: HotelAccountStage): string | undefined {
        if (!this.phase) return undefined;
        const errorCode = inList(errorCodes, code) ? code : this.code, accountStage = stage ?? this.stage;
        const step = prefix + this.phase + (this.method ? '-at-' + this.method.replace('.', '-') : '') + (errorCode ? '-code-' + errorCode : '') +
            (accountStage ? '-stage-' + accountStage : '') + (this.document ? '-document-' + this.document : '') + (this.polls ? '-polls-' + this.polls : '');
        // A tampered field collapses to no step, never a retained string.
        return hiltonAccountErrorDisplay(step).length ? step : undefined;
    }
}

const truths = ['true', 'false', 'absent', 'other'] as const;
const valueKinds = ['absent', 'null', 'array', 'string', 'number', 'boolean', 'object', 'other'] as const;
const configKinds = ['auth', 'guests', 'search', 'unsupported'] as const;
const endpointClasses = ['valid', 'different', 'invalid', 'over-limit'] as const;
const originClasses = ['same-origin', 'foreign'] as const;
const pathClasses = ['equal', 'different'] as const;
const versionClasses = ['valid', 'invalid', 'over-limit'] as const;
const configProfiles = ['auth', 'guests', 'search', 'catalog', 'pricing'] as const;
/** The seven session-read facts the compatibility supplement's entry guard reads. */
const sessionFacts = ['sdk.present', 'page.refusal', 'reference-page.present', 'login-title.present', 'page.signin-visible', 'page.password-visible', 'app-shell.present'] as const;
/** Which branch the compatibility case took, in the driver's own order: `waiting` (the document
 * was still interactive), the supplement's entry guards (`used` … `account-unclear`), its
 * secondary-tab outcomes (`search-unsettled` … `authenticated`), or `failed` / `cleanup-failed`. */
export const hiltonSupplementReasons = ['waiting', 'used', 'stage', 'session', 'account-replaced', 'account-unsettled', 'account-refused', 'account-unclear',
    'search-unsettled', 'search-config', 'search-metadata', 'guest-not-authenticated', 'guest-continuity', 'authenticated', 'failed', 'cleanup-failed'] as const;
export type HiltonSupplementReason = typeof hiltonSupplementReasons[number];
/** The decision of one compatibility case; the driver fills it, the sanitizer validates it. */
export interface HiltonSupplementDecision {reason?: HiltonSupplementReason; stage?: HotelAccountStage; searchKind?: typeof configKinds[number]}
type Truth = typeof truths[number];
/** One `hilton.configuration` read, reduced to closed classes. The only strings kept are the
 * endpoint path the extension retained (same-origin, bounded grammar) and an APP_VER the existing
 * public projection would export. Private diagnostics only. */
export interface HiltonConfigurationSample {
    phase: HiltonAccountPhase;
    /** The inspection of that proof the read belonged to (1-based, saturating). */
    inspection: number;
    document?: HiltonDocumentClass;
    present?: Truth;
    ownData?: Truth;
    kind?: typeof configKinds[number];
    profiles: Partial<Record<typeof configProfiles[number], Truth>>;
    endpoint: {type?: typeof valueKinds[number]; class?: typeof endpointClasses[number]; origin?: typeof originClasses[number]; userinfo?: Truth; query?: Truth; fragment?: Truth; path?: typeof pathClasses[number]; retainedPath?: string};
    version: {type?: typeof valueKinds[number]; class?: typeof versionClasses[number]; value?: string};
    complete: boolean;
    /** The driver's own account stage for the session read this configuration read followed. */
    sdkStage?: HotelAccountStage;
    /** That session read's seven entry facts, as closed truths. */
    session?: Partial<Record<typeof sessionFacts[number], Truth>>;
    /** The compatibility case's decision, when this read reached it. */
    supplement?: {reason: HiltonSupplementReason; stage?: HotelAccountStage; searchKind?: typeof configKinds[number]};
}
interface ConfigurationRead {
    facts: readonly {id: string; value: unknown}[];
    public: readonly {path: readonly (string | number)[]; value: unknown}[];
    complete: boolean;
}
/** The sample of one configuration read taken during the trace's current phase, or nothing.
 * `context`: the driver's stage and the facts of the session read this configuration read followed. */
export function hiltonConfigurationSample(read: ConfigurationRead, trace: HiltonAccountTrace, context?: {sdkStage?: unknown; session?: {facts?: unknown}}): HiltonConfigurationSample | undefined {
    if (!inList(hiltonAccountPhases, trace.phase)) return undefined;
    let session: Record<string, unknown> | undefined;
    if (context?.session) {
        const facts = Array.isArray(context.session.facts) ? context.session.facts as readonly {id?: unknown; value?: unknown}[] : [];
        session = {};
        for (const id of sessionFacts) session[id] = facts.find(f => f?.id === id)?.value;
    }
    const fact = <T extends readonly string[]>(id: string, list: T): T[number] | undefined => {
        const value = (Array.isArray(read.facts) ? read.facts : []).find(f => f.id === id)?.value;
        return inList(list, value) ? value : undefined;
    };
    const cell = (key: string) => (Array.isArray(read.public) ? read.public : []).find(c => Array.isArray(c.path) && c.path.length === 1 && c.path[0] === key)?.value;
    const profiles: Record<string, unknown> = {};
    for (const profile of configProfiles) profiles[profile] = fact('config.profile-' + profile, truths);
    return sanitizeHiltonConfigurationSample({
        phase: trace.phase, inspection: Math.min(hiltonPollCap, trace.polls + 1), document: trace.document,
        present: fact('config.present', truths), ownData: fact('config.own-data', truths), kind: fact('native-config.kind', configKinds),
        profiles,
        endpoint: {type: fact('config.endpoint-type', valueKinds), class: fact('config.endpoint', endpointClasses), origin: fact('config.endpoint-origin', originClasses),
            userinfo: fact('config.endpoint-userinfo', truths), query: fact('config.endpoint-query', truths), fragment: fact('config.endpoint-fragment', truths),
            path: fact('config.endpoint-path', pathClasses), retainedPath: cell('endpointPath')},
        version: {type: fact('config.version-type', valueKinds), class: fact('config.version', versionClasses), value: cell('APP_VER')},
        complete: read.complete === true,
        ...(context && 'sdkStage' in context ? {sdkStage: context.sdkStage} : {}), ...(session ? {session} : {}),
    });
}
/** The same sample with one compatibility decision attached, revalidated; the base fields are the sample's own. */
export function withHiltonSupplementDecision(sample: HiltonConfigurationSample, decision: HiltonSupplementDecision): HiltonConfigurationSample | undefined {
    return sanitizeHiltonConfigurationSample({...sample, supplement: {...decision}});
}

/** The sample rebuilt from any value: every field revalidated against its closed list, the
 * inspection bounded, the endpoint path kept only beside the same-origin plain-path classes and the
 * bounded path grammar, and APP_VER only as a string the existing public projection would export
 * (at most its 128 characters). Invalid fields are omitted; without a valid phase and inspection
 * there is no sample. Used when a sample is taken and again right before it is written. */
export function sanitizeHiltonConfigurationSample(sample: unknown): HiltonConfigurationSample | undefined {
    const own = (from: unknown, key: string): unknown => from !== null && typeof from === 'object' && Object.hasOwn(from, key) ? (from as Record<string, unknown>)[key] : undefined;
    const pick = <T extends readonly string[]>(from: unknown, key: string, list: T): T[number] | undefined => { const value = own(from, key); return inList(list, value) ? value : undefined; };
    const phase = own(sample, 'phase'), inspection = own(sample, 'inspection');
    if (!inList(hiltonAccountPhases, phase) || typeof inspection !== 'number' || !Number.isInteger(inspection) || inspection < 1 || inspection > hiltonPollCap) return undefined;
    const profilesIn = own(sample, 'profiles'), endpointIn = own(sample, 'endpoint'), versionIn = own(sample, 'version');
    const profiles: HiltonConfigurationSample['profiles'] = {};
    for (const profile of configProfiles) { const value = pick(profilesIn, profile, truths); if (value) profiles[profile] = value; }
    const endpoint: HiltonConfigurationSample['endpoint'] = {type: pick(endpointIn, 'type', valueKinds), class: pick(endpointIn, 'class', endpointClasses), origin: pick(endpointIn, 'origin', originClasses),
        userinfo: pick(endpointIn, 'userinfo', truths), query: pick(endpointIn, 'query', truths), fragment: pick(endpointIn, 'fragment', truths), path: pick(endpointIn, 'path', pathClasses)};
    const retained = own(endpointIn, 'retainedPath');
    if (endpoint.type === 'string' && endpoint.class === 'different' && endpoint.origin === 'same-origin' && endpoint.userinfo === 'false' && endpoint.query === 'false' && endpoint.fragment === 'false' && endpoint.path === 'different' && hiltonEndpointPath(retained)) endpoint.retainedPath = retained;
    const version: HiltonConfigurationSample['version'] = {type: pick(versionIn, 'type', valueKinds), class: pick(versionIn, 'class', versionClasses)};
    const value = own(versionIn, 'value');
    if (version.type === 'string' && version.class !== undefined && typeof value === 'string' && value.length <= 128 && publicEvidenceValue(value, 128)) version.value = value;
    // The three decision fields: closed lists only; a missing or invalid field stays missing.
    const extra: Pick<HiltonConfigurationSample, 'sdkStage' | 'session' | 'supplement'> = {};
    const sdkStage = pick(sample, 'sdkStage', hotelAccountStages);
    if (sdkStage) extra.sdkStage = sdkStage;
    const sessionIn = own(sample, 'session');
    if (sessionIn !== null && typeof sessionIn === 'object' && !Array.isArray(sessionIn)) {
        const session: NonNullable<HiltonConfigurationSample['session']> = {};
        for (const id of sessionFacts) { const value = pick(sessionIn, id, truths); if (value) session[id] = value; }
        extra.session = session;
    }
    const supplementIn = own(sample, 'supplement'), reason = pick(supplementIn, 'reason', hiltonSupplementReasons);
    if (reason) {
        const supplement: NonNullable<HiltonConfigurationSample['supplement']> = {reason};
        const stage = pick(supplementIn, 'stage', hotelAccountStages), searchKind = pick(supplementIn, 'searchKind', configKinds);
        if (stage) supplement.stage = stage;
        if (searchKind) supplement.searchKind = searchKind;
        extra.supplement = supplement;
    }
    return {phase, inspection, document: pick(sample, 'document', hiltonDocumentClasses), present: pick(sample, 'present', truths), ownData: pick(sample, 'ownData', truths),
        kind: pick(sample, 'kind', configKinds), profiles, endpoint, version, complete: own(sample, 'complete') === true, ...extra};
}

/** The account stage an earlier driver step names: `hilton-account` alone, or followed by a stage. */
function driverStage(step: string): {stage?: HotelAccountStage} | undefined {
    if (step === 'hilton-account' || step === prefix + 'login-form-unavailable') return {};
    const stage = step.slice(prefix.length);
    return step.startsWith(prefix) && inList(hotelAccountStages, stage) ? {stage} : undefined;
}

/** Give a failed Hilton account run its step. Failures before the driver ran and foreign steps
 * (pricing, catalog, credential document) are unchanged. A driver step keeps its account stage;
 * a connector code survives as part of the step. Labelling never changes the error code. */
export function labelHiltonAccountError(error: unknown, trace: HiltonAccountTrace | undefined): unknown {
    try {
        if (!(error instanceof HotelError) || !trace) return error;
        const step = error.step;
        if (step !== undefined && (step === 'hilton-account' || step.startsWith(prefix))) {
            if (hiltonAccountErrorDisplay(step).length) return error;
            const driver = driverStage(step);
            // A malformed Hilton account step collapses to no step.
            if (!driver) return new HotelError(error.code);
            return new HotelError(error.code, trace.step(undefined, driver.stage) ?? step);
        }
        if (step !== undefined && !inList(errorCodes, step)) return error;
        const code = step ?? (['HOTEL_SEARCH_TIMEOUT', 'LOGIN_TIMEOUT'].includes(error.code) ? 'timeout' : undefined);
        const labelled = trace.step(code);
        return labelled ? new HotelError(error.code, labelled) : error;
    } catch { return error; }
}

const any = (values: readonly string[]) => '(?:' + [...values].sort((a, b) => b.length - a.length).join('|') + ')';
const dashed = new Map(Object.keys(methods).map(method => [method.replace('.', '-'), method] as const));
const suffix = new RegExp('^(?:-at-(' + any([...dashed.keys()]) + '))?(?:-code-(' + any(errorCodes) + '))?(?:-stage-(' + any(hotelAccountStages) + '))?' +
    '(?:-document-(' + any(hiltonDocumentClasses) + '))?(?:-polls-([1-9][0-9]?))?$');
/** Only a complete step of the closed grammar is printed; anything else yields no lines. */
export function hiltonAccountErrorDisplay(step: string | undefined): string[] {
    if (!step || step.length > 256 || !step.startsWith(prefix)) return [];
    const matches: string[][] = [];
    for (const phase of hiltonAccountPhases) {
        const head = prefix + phase;
        if (!step.startsWith(head)) continue;
        const match = suffix.exec(step.slice(head.length));
        if (!match) continue;
        const [, method, code, stage, document, polls] = match;
        matches.push(['Stage: ' + phase, ...method ? ['Method: ' + dashed.get(method)!] : [], ...code ? ['Error: ' + code] : [], ...stage ? ['Account stage: ' + stage] : [],
            ...document ? ['Document: ' + document] : [], ...polls ? ['Polls: ' + polls] : []]);
    }
    return matches.length === 1 ? matches[0]! : [];
}
