/** One owned account tab on the new build (browser-primitives v1): its creation, readiness as a
 * bound top document, presentation to the person and removal. The generic counterpart of
 * extension-runtime/account-tabs.ts, which stays for legacy installations.
 *
 * A lost tab or operation keeps its own cause (C2: Delta's recovery tab ended as "cancelled"
 * though nobody closed it). "cancelled" means only this flow's own cancellation or a real close of
 * the page shown to the person. After a dispatched submission the tab is followed through its
 * navigation, including through other origins, and is bound again; it is never resubmitted. */
import {PrimitiveError} from '../../../browser-extension/src/primitives/client.js';
import type {PrimitiveGrant} from '../../../browser-extension/src/primitives/client.js';
import type {CommandParams, CommandResults, Placement, PrimitiveEvent} from '../../../browser-extension/src/primitives/wire.js';
import {AccountTabError, pause, requestCancelled, tabEnded} from '../extension-runtime/account-tabs.js';
import {elapsed, flightTrace} from '../flight-trace.js';
import {tabPlacement} from '../../../domain_api/tab-placement.js';
import type {BoundPage} from './sign-in.js';

const stepTimeoutMs = 5000, navigationTimeoutMs = 10000;

export class PrimitiveAccountTab {
    private human = false;
    private submitted = false;
    private removed = false;
    private closing: Promise<{confirmed: boolean}> | undefined;
    private bound: BoundPage | undefined;
    private seen: {url: string | null; status: number | null} = {url: null, status: null};
    private readonly stopEvents: () => void;
    private constructor(private readonly grant: PrimitiveGrant, readonly id: string, readonly source: string, private readonly signal: AbortSignal) {
        // Facts only: a removed tab ends later steps with its own cause; a changed document
        // drops the binding so the next readiness binds again.
        this.stopEvents = grant.onEvent((event: PrimitiveEvent) => {
            if (event.tab !== this.id) return;
            if (event.kind === 'tab.removed') this.removed = true;
            if (event.kind === 'tab.updated' && event.urlChanged) this.bound = undefined;
        });
    }
    /** Opens an owned tab at `url` and waits until its document is bound. `ownership` learns the
     * tab as soon as it exists (a failed open still closes it), or that a creation may have
     * happened without a reply, so the caller can report cleanup truthfully. */
    static async open(grant: PrimitiveGrant, source: string, url: string, signal: AbortSignal, placement: Placement = tabPlacement(source),
        ownership: {tab?: PrimitiveAccountTab; uncertain?: boolean} = {}): Promise<PrimitiveAccountTab> {
        if (signal.aborted) throw requestCancelled();
        let created: {tab: string};
        try { created = await grant.call('tab.create', {url, placement}, {timeoutMs: navigationTimeoutMs, stage: 'sign-in'}); }
        catch (error) {
            if (!(error instanceof PrimitiveError) || error.effect !== 'none') ownership.uncertain = true;
            throw failure(error, {human: false, submitted: false, aborted: signal.aborted, source});
        }
        const tab = ownership.tab = new PrimitiveAccountTab(grant, created.tab, source, signal);
        try { await tab.ready(); return tab; } catch (error) { await tab.close(); throw error; }
    }
    /** A submission may have been dispatched in this tab from now on. */
    markSubmitted(): void { this.submitted = true; }
    get presented(): boolean { return this.human; }
    private context() { return {human: this.human, submitted: this.submitted, aborted: this.signal.aborted, source: this.source}; }
    private live(): void {
        if (this.signal.aborted) throw requestCancelled();
        if (this.closing) throw tabEnded('tab-unknown', this.context());
        if (this.removed) throw tabEnded(this.human ? 'tab-closed' : this.submitted ? 'tab-gone-after-submission' : 'tab-gone', this.context());
    }
    private async call<C extends 'tab.state' | 'tab.navigate' | 'tab.present' | 'document.bind'>(command: C, params: CommandParams[C], timeoutMs = stepTimeoutMs): Promise<CommandResults[C]> {
        this.live();
        try { return await this.grant.call(command, params, {timeoutMs, stage: 'sign-in'}); }
        catch (error) { throw failure(error, this.context()); }
    }
    /** The current bound document, or none until the next readiness. */
    page(): BoundPage | undefined { return this.closing || this.signal.aborted ? undefined : this.bound; }
    /** The address and HTTP status of the document last bound, for the sign-in evidence only. */
    get shown(): {url: string | null; status: number | null} { return this.seen; }
    /** Waits until the tab shows a policy document and binds it. Off-policy pages end the flow
     * before a submission; after one they are followed until the deadline. */
    async ready(timeout = 20000): Promise<BoundPage> {
        this.bound = undefined;
        const started = performance.now(), end = Date.now() + timeout;
        let cause = 'unobserved';
        try {
            while (Date.now() < end) {
                const tab = await this.call('tab.state', {tab: this.id});
                if (tab.page === 'error') throw new AccountTabError('network-error');
                if (tab.pending || tab.status === 'loading') cause = 'pending-navigation';
                else if (tab.page === 'other') {
                    if (!this.submitted && !this.human) throw new AccountTabError('contract-unobserved');
                    cause = 'other-origin';
                } else if (tab.page === 'policy') {
                    try {
                        const bound = await this.call('document.bind', {tab: this.id});
                        if (bound.readyState !== 'loading') {
                            this.bound = {grant: this.grant, tab: this.id, document: bound.document, origin: bound.origin};
                            this.seen = {url: tab.href, status: bound.responseStatus ?? null};
                            return this.bound;
                        }
                        cause = 'document-loading';
                    } catch (error) {
                        // The document changed or left the policy between the two reads.
                        if (!(error instanceof AccountTabError) || error.reason !== 'injection-failed') throw error;
                        cause = 'document-changed';
                    }
                }
                await pause(Math.max(1, Math.min(250, end - Date.now())), this.signal);
            }
            throw new AccountTabError('ready-timeout');
        } catch (error) {
            flightTrace('sign-in', 'tab-ready', 'point', {source: this.source, outcome: 'failed', error: error instanceof AccountTabError ? error.reason : 'unclassified', cause, dur: elapsed(started)});
            throw error;
        }
    }
    async navigate(url: string): Promise<BoundPage> {
        this.bound = undefined;
        await this.call('tab.navigate', {tab: this.id, url}, navigationTimeoutMs);
        return this.ready();
    }
    /** Shows the tab to the person. From now on its disappearance is a real close. */
    async present(): Promise<void> { await this.call('tab.present', {tab: this.id}); this.human = true; }
    /** The person's page, without acting on it: bound and ready, or not yet (they may be at an
     * identity provider or mid-navigation). */
    async humanPageReady(): Promise<BoundPage | undefined> {
        const tab = await this.call('tab.state', {tab: this.id});
        if (tab.page === 'error') throw new AccountTabError('network-error');
        if (tab.pending || tab.page !== 'policy') return undefined;
        try { return await this.ready(2000); } catch (error) {
            if (error instanceof AccountTabError && ['ready-timeout', 'injection-failed', 'contract-unobserved'].includes(error.reason)) return undefined;
            throw error;
        }
    }
    /** Removes the tab once. A tab already gone is closed; any other doubt is unconfirmed. */
    close(): Promise<{confirmed: boolean}> {
        this.human = false; this.bound = undefined;
        return this.closing ??= (async () => {
            this.stopEvents();
            if (this.removed) return {confirmed: true};
            try { return await this.grant.call('tab.close', {tab: this.id}, {timeoutMs: stepTimeoutMs, stage: 'cleanup'}); }
            catch (error) { return {confirmed: error instanceof PrimitiveError && error.code === 'tab-gone'}; }
        })();
    }
}

/** A primitive failure as the account flow's finite cause. Read failures after a document
 * change are `injection-failed` (the caller binds again); everything else keeps its cause. */
export function failure(error: unknown, context: {human: boolean; submitted: boolean; aborted: boolean; source: string}): AccountTabError {
    if (error instanceof AccountTabError) return error;
    if (!(error instanceof PrimitiveError)) return new AccountTabError('injection-failed');
    switch (error.code) {
        case 'tab-gone': return tabEnded(context.human ? 'tab-closed' : context.submitted ? 'tab-gone-after-submission' : 'tab-gone', context);
        case 'cancelled': return tabEnded(context.aborted ? 'request-cancelled' : 'operation-ended', context);
        case 'epoch-lost': return primitiveEnded('connection-lost', context);
        case 'grant-unknown': return primitiveEnded('grant-unknown', context);
        case 'timeout': return new AccountTabError('ready-timeout');
        case 'network-error': return new AccountTabError('network-error');
        case 'document-changed': case 'stale-handle': case 'unauthorized-origin':
            return new AccountTabError('injection-failed', undefined, undefined, {point: 'readiness', kind: 'native-rejected', native: 'invalid-document'});
        default: return new AccountTabError('injection-failed');
    }
}
function primitiveEnded(cause: 'connection-lost' | 'grant-unknown', context: {source: string}): AccountTabError {
    flightTrace('sign-in', 'tab-failure', 'point', {source: context.source, outcome: 'failed', cause});
    return new AccountTabError('browser-required');
}
