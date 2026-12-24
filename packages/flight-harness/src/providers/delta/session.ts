/** One owned Delta tab over a primitive grant: open, settle, bind the current document, follow
 * navigations, and close. Each `ready()` binds the tab's current document; a navigation yields
 * a new document handle and a fresh `DeltaDom`, so per-document state (form marks, the offers
 * observer) starts over exactly as page-world state did for the extension scripts. */
import {primitiveDom, type DeltaDom, type PageFacts, type PrimitiveGrantLike} from './dom.js';
import type {BoundPage} from '../../account/sign-in.js';
import {tabPlacement} from '../../../../domain_api/tab-placement.js';

export class DeltaTabError extends Error { constructor(readonly reason: 'ready-timeout' | 'tab-gone' | 'page-unrecognized') { super(reason); } }
export const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const t = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    const stop = () => { clearTimeout(t); reject(signal!.reason); };
    signal?.addEventListener('abort', stop, {once: true});
});

export class DeltaTab {
    private bound: {document: string; dom: DeltaDom} | null = null;
    private removed = false;
    private readonly unsubscribe: () => void;
    private constructor(readonly grant: PrimitiveGrantLike, readonly tab: string, private readonly signal: AbortSignal, private readonly readyMs: number) {
        this.unsubscribe = grant.onEvent(event => { if (event.tab === tab && event.kind === 'tab.removed') this.removed = true; });
    }
    static async open(grant: PrimitiveGrantLike, url: string, signal: AbortSignal, readyMs = 20_000): Promise<DeltaTab> {
        const {tab} = await grant.call('tab.create', {url, placement: tabPlacement('delta')}, {step: 'delta.tab.create'});
        return new DeltaTab(grant, tab, signal, readyMs);
    }
    /** The current document once the tab has settled; a new document gets a new `DeltaDom`.
     * A page that has not settled within the page budget is a failure, not a longer wait.
     * `until`: a caller's own deadline, when earlier than the page budget. */
    async ready(until?: number): Promise<DeltaDom> {
        const end = Math.min(Date.now() + this.readyMs, until ?? Infinity);
        for (;;) {
            if (this.removed) throw new DeltaTabError('tab-gone');
            const state = await this.grant.call('tab.state', {tab: this.tab});
            if (state.status === 'complete' && !state.pending && state.page === 'policy') break;
            if (state.page === 'error') throw new DeltaTabError('page-unrecognized');
            if (Date.now() >= end) throw new DeltaTabError('ready-timeout');
            await pause(150, this.signal);
        }
        const {document} = await this.grant.call('document.bind', {tab: this.tab});
        if (this.bound?.document !== document) this.bound = {document, dom: primitiveDom(this.grant, document, () => this.facts())};
        return this.bound.dom;
    }
    /** The current document as the shared account interfaces see it (`BoundPage`). */
    async boundPage(): Promise<BoundPage> {
        const dom = await this.ready(), {origin} = await dom.page();
        return {grant: this.grant as unknown as BoundPage['grant'], tab: this.tab, document: dom.document, origin};
    }
    private async facts(): Promise<PageFacts> {
        const state = await this.grant.call('tab.state', {tab: this.tab});
        const url = state.href ? new URL(state.href) : null;
        return {origin: url?.origin ?? '', pathname: url?.pathname ?? '', readyState: state.status === 'complete' && !state.pending ? 'complete' : 'loading'};
    }
    async navigate(url: string): Promise<void> {
        this.bound = null;
        await this.grant.call('tab.navigate', {tab: this.tab, url}, {step: 'delta.tab.navigate'});
    }
    async close(): Promise<void> {
        this.unsubscribe();
        if (!this.removed) await this.grant.call('tab.close', {tab: this.tab}).catch(() => undefined);
    }
}
