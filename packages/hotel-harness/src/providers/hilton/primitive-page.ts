import type {Action, CommandClass, CommandParams, CommandResults, PrimitiveEvent, ReadField, ReadRow} from '../../../../browser-extension/src/primitives/wire.js';
import {currentPage, delay, type PageGuard} from '../../connector/page-budget.js';
import {HotelError} from '../../errors.js';
import type {PageRow} from './parse.js';
import {tabPlacement} from '../../../../domain_api/tab-placement.js';

/** Hilton's view of browser-primitives v1 (g0-contract.md): the structural shape of the
 * `PrimitiveClient` and `PrimitiveGrant` the transport owner hands to provider code. Provider code
 * imports no client, loader or policy module (the UX-0 audit); it only calls commands. Every
 * selector, URL, wait and interpretation below is Hilton's own and lives here, not in the extension. */
type GrantCommand = Exclude<keyof CommandParams, 'grant.open' | 'grant.close'>;
export interface HiltonGrant {
    call<C extends GrantCommand>(command: C, params: CommandParams[C], options?: {actionId?: string; timeoutMs?: number; step?: string}): Promise<CommandResults[C]>;
    onEvent?(listener: (event: PrimitiveEvent) => void): () => void;
    close(): Promise<unknown>;
}
/** Every class Hilton's policy grants: pages, reads, clicks, the login-response observer, the
 * GraphQL reads and credential preparation. */
export const hiltonClasses: CommandClass[] = ['tab', 'read', 'act', 'observe', 'request', 'credential'];

/** A primitive failure's code (`PrimitiveError` is matched by shape: provider code never imports it). */
export const primitiveCode = (error: unknown): string | undefined =>
    error !== null && typeof error === 'object' && typeof (error as {code?: unknown}).code === 'string' && 'effect' in error ? (error as unknown as {code: string}).code : undefined;
/** The page changed under a read: the caller binds the new document and reads again. */
export const documentMoved = (error: unknown): boolean => ['document-changed', 'stale-handle', 'tab-gone'].includes(primitiveCode(error) ?? '');
/** A primitive failure as the command's error. The connection loss is never a provider failure. */
export function primitiveFailure(error: unknown, step: string): unknown {
    const code = primitiveCode(error);
    if (!code) return error;
    if (code === 'epoch-lost') return new HotelError('HOTEL_BROWSER_CONNECTION_REQUIRED', 'hilton-prim-epoch-lost');
    if (code === 'network-error') return new HotelError('NETWORK_ERROR', `${step}-network-error`);
    if (code === 'timeout') return currentPage()?.expired() ? currentPage()!.expire() : new HotelError('NETWORK_ERROR', `${step}-timeout`);
    if (code === 'cancelled') return new HotelError('LOGIN_CANCELLED', `${step}-cancelled`);
    if (['unauthorized-origin', 'redirect-refused', 'document-changed', 'stale-handle', 'tab-gone'].includes(code)) return new HotelError('SITE_CHANGED', `${step}-${code}`);
    return new HotelError('UNEXPECTED_RESPONSE', `${step}-${code}`);
}

/** Per-call cap; the page step's end shortens it. */
const callCapMs = 10_000;
const pollMs = 250;
const factsTimeoutMs = 1000;
/** A row in the shape the shared parsers read (`parse.ts`), plus the node handle for an action.
 * `spaced` names the attributes whose raw value differed from its one-line form beyond its ends. */
export type HiltonRow = PageRow & {node?: string; digest?: string | null; spaced?: string[]};
/** The incumbent's dom.read gave attribute values in one-line form, which the shared parsers compare
 * against; the primitive read returns them raw (live r4 2026-12-20: Hilton's dates label never matched). */
const oneLine = (value: string) => value.replace(/[\s\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 2000);
function attributesOf(raw: NonNullable<ReadRow['attributes']>): Pick<HiltonRow, 'attributes' | 'spaced'> {
    const kept = raw.flatMap(a => a.value === null ? [] : [{name: a.name, value: a.value}]);
    const spaced = kept.filter(a => oneLine(a.value) !== a.value.trim()).map(a => a.name);
    return {attributes: kept.map(a => ({name: a.name, value: oneLine(a.value)})), ...spaced.length ? {spaced} : {}};
}
const rowOf = (row: ReadRow): HiltonRow => ({
    ...row.text !== undefined ? {text: row.text} : {}, ...row.tag !== undefined ? {tag: row.tag} : {}, ...row.visible !== undefined ? {visible: row.visible} : {},
    ...row.attributes ? attributesOf(row.attributes) : {}, ...row.node ? {node: row.node} : {}, ...row.digest !== undefined ? {digest: row.digest} : {}});

/** A bound document is evidence at interactive-or-better readiness, except a complete document under a
 * tab Chrome still reports loading: that is the outgoing document of a hidden navigation (no pending
 * address; the 1.0 2.10.1 guard), never read. An interactive document under a loading tab is read. */
const usable = (status: string, readyState: string): boolean => readyState === 'interactive' || readyState === 'complete' && status === 'complete';

/** One owned Hilton tab on one grant: created by its first page, navigated by every later one. */
export class HiltonTab {
    tab?: string;
    document?: string;
    href?: string;
    /** A moved document is bound again and the read repeated (off for one-look reads, which report it). */
    rebind = true;
    /** Set when this command runs signed out (the signed-out fallback): its pages are a visitor's, so a
     * signed-out page is expected, and `siteShowsSignedIn` records a page that showed an account anyway. */
    visitor?: {siteShowsSignedIn(): void};
    constructor(readonly grant: HiltonGrant) {}
    /** One command, bounded by the current page step (when there is one) and its own cap. */
    async call<C extends GrantCommand>(command: C, params: CommandParams[C], options: {timeoutMs?: number} = {}): Promise<CommandResults[C]> {
        const page: PageGuard | undefined = currentPage();
        if (!page) return this.grant.call(command, params, {timeoutMs: options.timeoutMs ?? callCapMs});
        const timeoutMs = Math.max(1, Math.min(options.timeoutMs ?? callCapMs, page.left()));
        return page.bounded(() => this.grant.call(command, params, {timeoutMs}));
    }
    /** Loads `url` in this tab (an inactive tab on first use) and waits for its interactive document. */
    async open(url: string): Promise<string> {
        this.document = undefined;
        if (this.tab) await this.call('tab.navigate', {tab: this.tab, url});
        else this.tab = (await this.call('tab.create', {url, placement: tabPlacement('hilton')})).tab;
        return this.ready();
    }
    /** The tab's current document once it is a Hilton page at interactive-or-better readiness. */
    async ready(): Promise<string> {
        for (;;) {
            const state = await this.call('tab.state', {tab: this.tab!});
            if (!state.pending && state.page === 'policy' && (state.status === 'complete' || state.status === 'loading')) {
                try {
                    const bound = await this.call('document.bind', {tab: this.tab!});
                    if (usable(state.status, bound.readyState)) { this.document = bound.document; this.href = state.href ?? undefined; return bound.document; }
                } catch (error) { if (!documentMoved(error)) throw error; }
            } else if (state.page === 'error') throw new HotelError('NETWORK_ERROR', 'hilton-prim-page-error');
            else if (state.page === 'other' && !state.pending) throw new HotelError('SITE_CHANGED', 'hilton-prim-left-hilton');
            await this.pause(pollMs);
        }
    }
    /** Value-free tab facts for a wait's trace: the placement, G0's visibilityState (`unknown` when it
     * cannot be read), and the frozen and discarded flags. One short `tab.state` outside the page
     * bound, so a wait that just failed at its page end still reports them; never throws. */
    async facts(): Promise<Record<string, number>> {
        const state = this.tab ? await this.grant.call('tab.state', {tab: this.tab}, {timeoutMs: factsTimeoutMs}).catch(() => undefined) : undefined;
        return {[`placement-${tabPlacement('hilton')}`]: 1, [`visibility-${state?.visibilityState ?? 'unknown'}`]: 1, frozen: state?.frozen ? 1 : 0, discarded: state?.discarded ? 1 : 0};
    }
    /** The current URL of a Hilton page (null elsewhere), without binding. */
    async where(): Promise<string | null> { return (await this.call('tab.state', {tab: this.tab!})).href; }
    async pause(ms: number): Promise<void> {
        const page = currentPage();
        if (page) await page.pause(ms); else await delay(ms);
    }
    /** A bounded read of `selector` in the bound document, rebinding once if the page replaced it.
     * Text and text digests are the rendered text (`innerText`), as the legacy reads and parsers saw
     * it: block boundaries separate words and hidden descendants are left out. */
    async read(selector: string, options: {fields?: ReadField[]; attributes?: string[]; limit?: number; text?: number; digest?: CommandParams['dom.read']['digest']} = {}): Promise<HiltonRow[]> {
        return (await this.covered(selector, options)).rows;
    }
    /** `read` with its coverage: `complete` is false when the page walk was cut short (rows may be missing). */
    async covered(selector: string, options: {fields?: ReadField[]; attributes?: string[]; limit?: number; text?: number; digest?: CommandParams['dom.read']['digest']} = {}): Promise<{rows: HiltonRow[]; complete: boolean}> {
        const result = await this.query(selector, options);
        return {rows: result.rows.map(rowOf), complete: result.complete !== false};
    }
    /** One look at the tab's current document without waiting or navigating: bound when it is a
     * Hilton page at interactive-or-better readiness, otherwise undefined. A moved document is
     * undefined too. */
    async bindNow(): Promise<string | undefined> {
        const state = await this.call('tab.state', {tab: this.tab!});
        if (state.pending || state.page !== 'policy' || !(state.status === 'complete' || state.status === 'loading')) return undefined;
        try {
            const bound = await this.call('document.bind', {tab: this.tab!});
            if (!usable(state.status, bound.readyState)) return undefined;
            this.document = bound.document; this.href = state.href ?? undefined;
            return bound.document;
        } catch (error) { if (documentMoved(error)) return undefined; throw error; }
    }
    async count(selector: string): Promise<number> { return (await this.query(selector, {fields: ['tag'], limit: 1})).total; }
    private async query(selector: string, options: {fields?: ReadField[]; attributes?: string[]; limit?: number; text?: number; digest?: CommandParams['dom.read']['digest']}): Promise<CommandResults['dom.read']> {
        const fields = options.fields ?? ['text', ...options.attributes ? ['attributes' as const] : []];
        const params = (document: string): CommandParams['dom.read'] => ({document, path: [{css: selector}], fields, ...options.attributes ? {attributes: options.attributes} : {},
            text: 'rendered', limit: options.limit ?? 200, maxText: options.text ?? 600, ...options.digest ? {digest: options.digest} : {}});
        if (!this.document) await this.ready();
        try { return await this.call('dom.read', params(this.document!)); }
        catch (error) {
            if (!documentMoved(error) || !this.rebind) throw error;
            await this.ready();
            return this.call('dom.read', params(this.document!));
        }
    }
    /** Acts on a node the current document's read returned. */
    async act(node: string, action: Action): Promise<CommandResults['dom.act']> { return this.call('dom.act', {document: this.document!, node, action}); }
    async value(path: string[]): Promise<unknown> {
        if (!this.document) await this.ready();
        return (await this.call('page.value', {document: this.document!, path})).value;
    }
    async close(): Promise<void> {
        const tab = this.tab;
        this.tab = undefined; this.document = undefined;
        if (tab) await this.grant.call('tab.close', {tab}, {timeoutMs: callCapMs});
    }
}
