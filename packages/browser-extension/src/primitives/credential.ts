/** Mechanical credential fill on prepared targets (g0-contract.md section 6). G0 owns the
 * page-side mechanics only: re-verifying the prepared facts before filling and again before
 * submitting, filling in the world the signed worker authorized, an optional equality check,
 * at most one submission, and clearing unsubmitted values. Tickets, sealing, the flight channel
 * and the worker's authorization belong to K, which calls `PrimitiveExecutor.fillPrepared` with
 * the unsealed secret. Durable suppression is recorded before any dispatch and survives
 * reconnect and restart through the store K wires. */
import type {PreparedTargets} from './grant.js';

/** `document` is the prepared document the ticket names; when present the executor checks it
 * explicitly and answers stage `changed` unless it is that bound, unretired document. */
export interface FillRequest {grant: string; document?: string; targets: string; factsDigest: string; actionId: string; expiresAt: number; secret: {username?: string; password?: string}}
export interface FillResult {filled: boolean; submitted: 'dispatched' | 'not-dispatched' | 'unknown'; stage: 'refused' | 'suppressed' | 'changed' | 'fill' | 'check' | 'submit' | 'done'}
export interface SuppressionStore {has(key: string): Promise<boolean>; add(key: string): Promise<void>}
export interface FillDeps {
    /** Runs one page request in the prepared document; rejects with `{dispatched: true}` when the
     * injection may have run, and with `{ran: false}` when it was refused before Chrome was asked. */
    isolated(request: Record<string, unknown>, acting: boolean): Promise<unknown>;
    main(request: Record<string, unknown>, acting: boolean): Promise<unknown>;
    suppression: SuppressionStore; lane: string; now(): number; newId(): string;
}

export async function runCredentialFill(deps: FillDeps, prepared: PreparedTargets, request: FillRequest): Promise<FillResult> {
    const secret = {...request.secret};
    try {
        const key = `${deps.lane}:${request.actionId}`;
        if (await deps.suppression.has(key)) return {filled: false, submitted: 'not-dispatched', stage: 'suppressed'};
        if (deps.now() >= request.expiresAt) return {filled: false, submitted: 'not-dispatched', stage: 'refused'};
        await deps.suppression.add(key);
        const facts = JSON.parse(prepared.facts) as {submit: 'click' | 'none'; check: {target: 'username' | 'password'; ownKeyPrefix: string; path: string[]} | null; mode: 'native-set' | 'keys'};
        const events = prepared.events ? {events: prepared.events} : {};
        const base = {op: 'cred.fill', fill: prepared.handle, targets: prepared.targets, facts: prepared.facts, submitMethod: prepared.submitMethod, ...events};
        // `unsent`: the submit was certainly not clicked, so the fields are emptied even when the
        // button was replaced or the ticket has expired. After a possible click only what still fits is.
        // Either way only fields this fill wrote: the ISOLATED world marks its own, and `wrote` says that
        // the MAIN world wrote or, its reply lost, may have. Whatever such a field holds by then is emptied.
        let wrote = false;
        const clear = async (unsent = true) => { try { await deps.isolated({...base, secret: null, phase: 'clear', ...unsent ? {unsent} : {}, ...wrote ? {wrote} : {}}, false); } catch { /* best effort, no credential */ } };
        let filled = false, dispatched = false;
        try {
            if (prepared.world === 'ISOLATED' && !facts.check) {
                dispatched = facts.submit === 'click';
                const state = await deps.isolated({...base, secret, phase: facts.submit === 'click' ? 'fill-submit' : 'fill'}, true);
                if (state === 'dispatched') return {filled: true, submitted: 'dispatched', stage: 'done'};
                if (state === 'filled') return {filled: true, submitted: 'not-dispatched', stage: 'done'};
                await clear();
                return {filled: false, submitted: 'not-dispatched', stage: state === 'not-filled' ? 'fill' : 'changed'};
            }
            if (prepared.world === 'MAIN') {
                const tag = deps.newId();
                if (await deps.isolated({...base, secret: null, phase: 'tag', tag}, false) !== 'tagged') return {filled: false, submitted: 'not-dispatched', stage: 'changed'};
                wrote = true;
                const state = await deps.main({op: 'fill', tag, secret, mode: facts.mode, facts: prepared.facts, ...events}, true)
                    .catch((error: {ran?: unknown; dispatched?: unknown}) => { wrote = error?.ran !== false && error?.dispatched !== false; throw error; });
                // Any other answer comes before the first write.
                if (state !== 'filled') return {filled: false, submitted: 'not-dispatched', stage: 'fill'};
                // K3: the authorized nodes hold the value and still match the facts.
                if (await deps.isolated({...base, secret, phase: 'verify', tag}, false) !== 'verified') { await clear(); return {filled: false, submitted: 'not-dispatched', stage: 'changed'}; }
            } else if (await deps.isolated({...base, secret, phase: 'fill'}, true) !== 'filled') { await clear(); return {filled: false, submitted: 'not-dispatched', stage: 'fill'}; }
            filled = true;
            if (facts.check) {
                const node = facts.check.target === 'username' ? prepared.targets.username : prepared.targets.password;
                const tag = deps.newId();
                const tagged = node !== undefined && await deps.isolated({op: 'tag', node, tag, compare: false}, false);
                const probe = tagged ? await deps.main({op: 'probe', tag, ownKeyPrefix: facts.check.ownKeyPrefix, path: facts.check.path, report: 'equals-native-value'}, false) as {result?: unknown} : undefined;
                if (probe?.result === 'different') { await clear(); return {filled: true, submitted: 'not-dispatched', stage: 'check'}; }
            }
            if (facts.submit === 'none') return {filled: true, submitted: 'not-dispatched', stage: 'done'};
            dispatched = true;
            const state = await deps.isolated({...base, secret: null, phase: 'submit'}, true);
            if (state === 'dispatched') return {filled: true, submitted: 'dispatched', stage: 'done'};
            await clear();
            return {filled, submitted: 'not-dispatched', stage: 'changed'};
        } catch (error) {
            const maybe = dispatched && (error as {dispatched?: unknown})?.dispatched !== false;
            await clear(!maybe || (error as {ran?: unknown})?.ran === false);
            return {filled, submitted: maybe ? 'unknown' : 'not-dispatched', stage: maybe ? 'submit' : 'fill'};
        }
    } finally {
        for (const s of [secret, request.secret]) { if (s.password !== undefined) s.password = ''; if (s.username !== undefined) s.username = ''; }
    }
}
