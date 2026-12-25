import type {CommandName, CommandParams, CommandResults, ReadField, ReadRow} from '../../../../../browser-extension/src/primitives/wire.js';
import {delay, inPage, type PageGuard, type PageKind} from '../../../connector/page-budget.js';
import {HotelError} from '../../../errors.js';
import type {IhgRow} from '../parse.js';
import {readIhgPageFacts} from './account.js';
import {tabPlacement} from '../../../../../domain_api/tab-placement.js';

/** IHG over browser-primitives v1 (requirement 0): the extension only reads, acts and reports; every
 * selector, page step and interpretation for IHG lives in this directory. Provider code receives a
 * grant from its runner and never sees the transport, the policy or the client module. */
type GrantCommand = Exclude<CommandName, 'grant.open' | 'grant.close'>;
/** The part of `PrimitiveGrant` IHG uses (structural: provider code does not import the client). */
export interface IhgGrant {
    call<C extends GrantCommand>(command: C, params: CommandParams[C], options?: {timeoutMs?: number; actionId?: string}): Promise<CommandResults[C]>;
}
/** One proved IHG run as the runner lends it: the grant, the command's cancellation and end, and the
 * proved account tab the work navigates. */
/** `visitor`: the command runs signed out (the signed-out fallback); its pages are a visitor's.
 * `hidden`: the tab draws while hidden (`LocalHotelOperation.hidden`), so it is never shown and no step takes a front turn.
 * `tab` is empty until the first page of a hidden read opens it, which `opened` reports. */
export interface IhgSession {grant: IhgGrant; signal: AbortSignal; deadline: number; tab: string; visitor?: boolean; hidden?: boolean; opened?: (tab: string) => void}
const remaining = (session: Pick<IhgSession, 'signal' | 'deadline'>) => { if (session.signal.aborted) throw new HotelError('UNEXPECTED_RESPONSE'); return session.deadline - Date.now(); };
/** A primitive failure's code, read structurally (`PrimitiveError`). */
export const primitiveCode = (error: unknown): string | undefined => typeof (error as {code?: unknown} | null)?.code === 'string' && (error as {effect?: unknown}).effect !== undefined ? (error as {code: string}).code : undefined;

/** Test seam: the pause between polls (production: a real delay). */
export const ihgPrimitiveSeams: {sleep: (ms: number, signal: AbortSignal) => Promise<void>} = {sleep: delay};
const pollMs = 500;
/** Spacing between this command's page transitions (no bursts). */
const transitionGapMs = 4000;

/** One page step's view of the grant: every call is bounded by the step's fixed end (its timeout is
 * clamped to the time left), and a primitive timeout inside a live step is this page's timeout. */
export class IhgPage {
    constructor(readonly session: IhgSession, readonly guard: PageGuard) {}
    get signal() { return this.session.signal; }
    remaining() { return remaining(this.session); }
    async call<C extends GrantCommand>(command: C, params: CommandParams[C]): Promise<CommandResults[C]> {
        const left = this.guard.left();
        if (left < 1) this.guard.live();
        try { return await this.guard.bounded(() => this.session.grant.call(command, params, {timeoutMs: Math.max(1, Math.min(30000, left))})); }
        catch (error) {
            if (primitiveCode(error) === 'timeout' && this.remaining() > 0) throw new HotelError('HOTEL_PAGE_TIMEOUT', `page-${this.guard.kind}-${this.guard.phase()}-timeout`);
            throw error;
        }
    }
    pause(ms = pollMs) { return this.guard.pause(ms, ihgPrimitiveSeams.sleep, this.signal); }
    async until(ready: () => Promise<boolean>): Promise<void> { while (!await ready()) await this.pause(); }
    /** Rows of one CSS selector in the bound document, as the parsers read them. `text: 'rendered'`
     * reads the rendered text (innerText) instead of every text node. */
    async rows(document: string, css: string, fields: ReadField[], options: {attributes?: string[]; limit?: number; maxText?: number; maxNodes?: number; root?: string; text?: 'rendered'} = {}): Promise<{rows: IhgRow[]; total: number; complete: boolean}> {
        const read = await this.call('dom.read', {document, path: [{css}], fields, ...options.root ? {root: options.root} : {}, ...options.attributes ? {attributes: options.attributes} : {},
            limit: options.limit ?? 200, ...options.maxText ? {maxText: options.maxText} : {}, ...options.maxNodes ? {maxNodes: options.maxNodes} : {}, ...options.text ? {text: options.text} : {}});
        return {rows: read.rows.map(toRow), total: read.total, complete: read.complete};
    }
    async count(document: string, css: string, maxNodes?: number): Promise<number> { return (await this.rows(document, css, ['tag'], {limit: 1, ...maxNodes ? {maxNodes} : {}})).total; }
    /** One click; true when the page reports it performed. */
    async click(document: string, node: unknown): Promise<boolean> { return (await this.call('dom.act', {document, node: String(node), action: {kind: 'click'}})).performed; }
    async scroll(document: string, node: unknown): Promise<void> { await this.call('dom.act', {document, node: String(node), action: {kind: 'scroll', block: 'center'}}); }
}
const toRow = (row: ReadRow): IhgRow => ({
    ...row.text !== undefined ? {text: row.text} : {}, ...row.attributes ? {attributes: row.attributes} : {},
    ...row.visible !== undefined ? {visible: row.visible} : {}, ...row.tag !== undefined ? {tag: row.tag} : {}, ...row.node !== undefined ? {node: row.node} : {},
});

/** One page step inside the shared page guard; it completes on return. */
export const primitivePage = <T>(session: IhgSession, kind: PageKind, work: (page: IhgPage) => Promise<T>): Promise<T> => {
    const step = inPage({kind, provider: 'ihg', operationEnd: session.deadline}, async guard => { const value = await work(new IhgPage(session, guard)); guard.complete(); return value; });
    return session.visitor ? step.catch(async (error: unknown) => { throw await visitorStop(session, kind, error); }) : step;
};
/** A page failure the look below may name instead (a refusal or challenge page reads as any of them). */
const pageFailures = new Set(['HOTEL_PAGE_TIMEOUT', 'HOTEL_PAGE_NOT_RENDERED', 'SITE_CHANGED']);
/** A signed-out run has no final proof to find a refusal or a challenge, so a failed page step of a
 * visitor looks at the tab once (as Hilton's visitor leave samples its page): a refusal is
 * ACCESS_DENIED and a challenge VERIFICATION_REQUIRED, never a page left not read and the run going on.
 * Anything else, or a look that cannot be taken, keeps the page's own failure. */
async function visitorStop(session: IhgSession, kind: PageKind, error: unknown): Promise<unknown> {
    if (!(error instanceof HotelError) || !pageFailures.has(error.code) || session.signal.aborted || session.deadline <= Date.now()) return error;
    try {
        const facts = await inPage({kind, provider: 'ihg', operationEnd: session.deadline}, async guard => {
            const page = new IhgPage(session, guard), document = await new IhgTab(session.tab).current(page);
            const read = document === undefined ? undefined : await readIhgPageFacts(page, document);
            guard.complete();
            return read;
        });
        // As `interpretIhgPage`: a refusal first, then a challenge.
        if (facts?.refusal) return new HotelError('ACCESS_DENIED', `ihg-${kind}-refusal`);
        if (facts?.challenge) return new HotelError('VERIFICATION_REQUIRED', `ihg-${kind}-challenge`);
    } catch { /* the look is not taken: the page's own failure stands */ }
    return error;
}

/** The session's tab, navigated by every page of the command and spaced apart. Each landing is bound
 * once it reads interactive or better on a policy document. */
export class IhgTab {
    private last = 0;
    constructor(public id: string) {}
    async open(page: IhgPage, url: string): Promise<string> {
        const wait = this.last + transitionGapMs - Date.now();
        if (this.last && wait > 0) await page.guard.pause(wait, ihgPrimitiveSeams.sleep, page.signal);
        this.last = Date.now();
        if (this.id) await page.call('tab.navigate', {tab: this.id, url});
        else {
            this.id = page.session.tab = (await page.call('tab.create', {url, placement: tabPlacement('ihg')})).tab;
            page.session.opened?.(this.id);
        }
        return this.ready(page);
    }
    /** The tab's current top document, once it is a loaded policy page (interactive or complete). */
    async ready(page: IhgPage): Promise<string> {
        for (;;) {
            const state = await page.call('tab.state', {tab: this.id});
            if (!state.pending && state.page === 'policy' && state.status !== 'unloaded') {
                try {
                    const bound = await page.call('document.bind', {tab: this.id});
                    if (bound.readyState !== 'loading') return bound.document;
                } catch (error) { if (primitiveCode(error) !== 'document-changed') throw error; }
            }
            await page.pause(250);
        }
    }
    /** The tab's current top document as it stands, without waiting or navigating: undefined while it
     * is loading, pending or not a policy page. */
    async current(page: IhgPage): Promise<string | undefined> {
        const state = await page.call('tab.state', {tab: this.id});
        if (state.pending || state.page !== 'policy' || state.status === 'unloaded') return undefined;
        const bound = await page.call('document.bind', {tab: this.id});
        return bound.readyState === 'loading' ? undefined : bound.document;
    }
    /** The tab's state as Chrome reports it now. */
    state(page: IhgPage) { return page.call('tab.state', {tab: this.id}); }
    /** The tab's current href (policy documents only). */
    async href(page: IhgPage): Promise<string | null> { return (await page.call('tab.state', {tab: this.id})).href; }
}
