/** The credential path on the new build (g0-contract.md section 6; plan-6-final, decision 2).
 *
 * 1. The harness names the targets (the source's adapter, `SignInAdapter.targets`).
 *    Before a password step, submit-guard.ts looks for the page's own submit handler; before every step
 *    it makes the form a POST form, so that the browser itself cannot send it in a URL, and judges
 *    what step 2 registered before step 3.
 * 2. `credential.prepare` registers and redacts them; the extension reports mechanical facts
 *    (origin, input types, form action and formaction, world) and their digest.
 * 3. The signed worker authorizes those facts against its per-source origin policy and releases
 *    the secret to the extension by sealed one-use ticket (`CredentialChannel`, implemented by K).
 * 4. The extension fills, submits at most once, and returns mechanical status only.
 *
 * The ordinary harness never holds the secret. An entry whose submission is not known to be
 * undispatched is never repeated in the flow that made it; the extension's durable suppression
 * (keyed by lane and action ID, wired by K) refuses a replay of the same action across reconnects.
 *
 * On a site that is switched on, the password extension takes the place of the browser extension in
 * steps 2 to 4 (`PasswordExtensionEntry`): `credential.prepare` is never called there. */
import {randomUUID} from 'node:crypto';
import type {CredentialFacts} from '../../../browser-extension/src/primitives/wire.js';
import type {PasswordRoute, PasswordSide, Unavailable} from '../../../password-extension/src/local/index.js';
import {ConnectorError} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {pairingRefusal, type PairingRefusal} from '../../../credential-worker/src/prepared-recovery/transport.js';
import {requestCancelled} from '../extension-runtime/account-tabs.js';
import type {BoundPage, CredentialStep, SignInAdapter} from './sign-in.js';
import {preparedByPost, submitByPost, submitGuard, type SubmitMethod} from './submit-guard.js';
import {flightTrace} from '../flight-trace.js';

/** What the harness hands the signed worker for one entry: where (grant, document, the prepared
 * targets), what was observed (the facts and their digest, which K binds into the signed offer),
 * and which attempt (operation, attempt, action ID). No secret and no identifier. */
export interface CredentialEntryRequest {
    source: string; profile: string; operation: string; attempt: string; actionId: string;
    step: CredentialStep; grant: string; document: string;
    prepared: {targets: string; facts: CredentialFacts; factsDigest: string};
}
/** The extension's mechanical status, relayed by the worker. `unknown` covers every case where a
 * submission may have been dispatched without confirmation. */
export interface CredentialEntryResult {filled: boolean; submitted: 'dispatched' | 'not-dispatched' | 'unknown'; stage: string}
/** K's side: authorize, seal and deliver one entry. A pre-dispatch refusal (`preDispatchRefusal`)
 * means the worker was refused before anything was published or dispatched; it propagates to the
 * caller as that typed failure. Any other rejection counts as an unknown submission. */
export interface CredentialChannel {
    enter(request: CredentialEntryRequest, signal: AbortSignal): Promise<CredentialEntryResult>;
}
/** The other way to enter, on a site that is switched on. `ready`: the password extension's side with
 * the channel through it, or why it cannot be used now; then nothing is entered and the person signs in. */
export interface PasswordExtensionEntry {
    ready(): Promise<{side: Pick<PasswordSide, 'prepare'>; channel: CredentialChannel} | Unavailable>;
}
/** The channel's typed refusals before dispatch (airline-installation-merged.md A3). */
export type PreDispatchRefusal = PairingRefusal | 'update-required';
/** Which pre-dispatch refusal an error is: K's pairing classifier (a `PairingAmbiguousError` keeps
 * the wire code pairing-required), or a `ConnectorError` 'update-required'. Anything else is none. */
export function preDispatchRefusal(error: unknown): PreDispatchRefusal | undefined {
    return pairingRefusal(error) ?? (error instanceof ConnectorError && error.code === 'update-required' ? 'update-required' : undefined);
}

export type EntryOutcome = 'dispatched' | 'not-dispatched' | 'unknown' | 'unusable' | 'changed';
/** real-fl4: the worker's mechanical entry result, value-free: the step, the submission status and
 * the extension's closed stage name (any other shape reads `other`), and whether it filled. */
function entryTrace(source: string, step: CredentialStep, submitted: string, result: CredentialEntryResult | undefined): void {
    const stage = result && /^[a-z][a-z0-9-]{0,31}$/.test(result.stage) ? result.stage : result ? 'other' : 'none';
    flightTrace('sign-in', 'credential-entry', 'point', {source, cause: `${step}.${submitted}.${stage}`, ...(result ? {counts: {filled: result.filled ? 1 : 0}} : {})});
}
/** Which extension an entry goes through, or why the password extension did not take it. */
function routeTrace(source: string, route: PasswordRoute, refused?: string): void {
    flightTrace('sign-in', 'password-route', 'point', {source, outcome: refused ? 'refused' : 'completed', cause: refused ? `${route}.${refused}` : route});
}
/** Thrown when this flow would enter a credential again after an uncertain submission. */
export class SubmissionReplayRefused extends Error { constructor() { super('submission-replay-refused'); } }

/** One flow's credential entries. Each step is entered at most once while its outcome is not
 * `not-dispatched`, and after any uncertain entry no entry of any step follows. */
export class CredentialEntries {
    private readonly attempt = randomUUID();
    private uncertain = false;
    private readonly dispatched = new Set<CredentialStep>();
    /** The forms made POST here (submit-guard.ts): a later step judges them as the page made them. */
    private readonly madePost = new Set<string>();
    constructor(private readonly via: CredentialChannel | PasswordExtensionEntry, private readonly scope: {source: string; profile: string; operation: string}) {}
    /** Whether an entry may still have been dispatched without confirmation. */
    get ambiguous(): boolean { return this.uncertain; }
    async enter(page: BoundPage, adapter: Pick<SignInAdapter, 'targets'>, step: CredentialStep, signal: AbortSignal,
        /** Until when a password step may wait for the page's own submit handler (submit-guard.ts). */
        readyBy: number): Promise<EntryOutcome> {
        if (this.uncertain || this.dispatched.has(step) || step !== 'identifier' && (this.dispatched.has('password') || this.dispatched.has('credentials')))
            throw new SubmissionReplayRefused();
        const named = await adapter.targets(page, step);
        if ('refused' in named) return named.refused;
        const {username, password, submit} = named.targets;
        if (password && submit) {
            const {proof, waitedMs} = await submitGuard(page, {password, submit}, readyBy, signal, this.madePost), refused = proof === 'none';
            flightTrace('sign-in', 'submit-guard', 'point', {source: this.scope.source, outcome: refused ? 'refused' : 'completed', cause: refused ? 'submit-handler-not-ready' : proof, counts: {'wait-ms': waitedMs}});
            if (refused) return 'unusable';
        }
        const {source} = this.scope, extension = 'ready' in this.via ? await this.via.ready() : undefined;
        /** Nothing was entered: `unusable` hands the page to the person. */
        const unavailable = ({unavailable}: Unavailable): EntryOutcome => {
            routeTrace(source, 'password-extension', unavailable);
            if (unavailable === 'cancelled') throw requestCancelled();
            return 'unusable';
        };
        if (extension && 'unavailable' in extension) return unavailable(extension);
        const made: {method?: SubmitMethod} = {};
        const post = async () => {
            if (!submit) return;
            made.method = await submitByPost(page, {field: (password ?? username)!, submit}, this.madePost);
            flightTrace('sign-in', 'submit-method', 'point', {source: this.scope.source, outcome: 'completed', cause: made.method});
        };
        // Preparation has no effect: a failure here leaves nothing dispatched.
        let prepared: Parameters<typeof preparedByPost>[1], where: Pick<CredentialEntryRequest, 'grant' | 'document' | 'prepared'>;
        if (extension) {
            const step = await extension.side.prepare({grant: page.grant, document: page.document, ...named, post});
            if ('unavailable' in step) return unavailable(step);
            if ('refused' in step) { routeTrace(source, 'password-extension', step.refused); return step.changed ? 'changed' : 'unusable'; }
            prepared = step; where = step.entry;
        } else {
            await post();
            const answer = await page.grant.call('credential.prepare', {document: page.document, ...named});
            prepared = answer; where = {grant: page.grant.id, document: page.document, prepared: answer};
        }
        if (made.method && !preparedByPost(made.method, prepared)) {
            flightTrace('sign-in', 'submit-method', 'point', {source: this.scope.source, outcome: 'refused', cause: 'form-not-post'});
            return 'unusable';
        }
        const request: CredentialEntryRequest = {...this.scope, attempt: this.attempt, actionId: randomUUID(), step, ...where};
        routeTrace(source, extension ? 'password-extension' : 'browser-extension');
        // Claimed before the request leaves: a lost reply is an unknown submission.
        this.uncertain = true;
        let result: CredentialEntryResult;
        try { result = await (extension?.channel ?? this.via as CredentialChannel).enter(request, signal); }
        catch (error) {
            // A typed refusal before dispatch left nothing behind: no submission is claimed and
            // the refusal ends the flow as itself. Any other rejection may follow a dispatch.
            const refusal = preDispatchRefusal(error);
            entryTrace(this.scope.source, step, refusal ? `refused-${refusal}` : 'rejected', undefined);
            if (refusal) { this.uncertain = false; throw error; }
            return 'unknown';
        }
        entryTrace(this.scope.source, step, result.submitted, result);
        if (result.submitted === 'not-dispatched') { this.uncertain = false; return 'not-dispatched'; }
        if (result.submitted === 'unknown') return 'unknown';
        this.uncertain = false; this.dispatched.add(step);
        return 'dispatched';
    }
}