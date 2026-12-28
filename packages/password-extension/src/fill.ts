/** The service worker's half of a fill: finds the marked tab, prepares its fields, and carries one
 * fill through, in the order of the browser extension's `primitives/credential.ts`. */
import {look, passwordPage, type PageReply, type PageRequest} from './page.js';
import {passwordMain, type MainRequest} from './main-page.js';
import {marks, sites, type CredentialFacts, type FormMethod, type Prepared, type PrepareRefusal, type PrepareRequest, type Source} from './protocol.js';
import {hex, randomHex, type FillRequest, type FillResult} from './sealed.js';
import type {PasswordStore} from './store.js';

export interface FillTab {id?: number; url?: string; pendingUrl?: string; active?: boolean; discarded?: boolean; frozen?: boolean}
/** The part of `chrome` used here. */
export interface FillChrome {
    tabs: {get(id: number): Promise<FillTab>; query(filter: {url: string[]}): Promise<FillTab[]>};
    scripting: {executeScript(options: {target: {tabId: number; documentIds?: string[]; frameIds?: number[]}; injectImmediately: true; world: 'ISOLATED' | 'MAIN';
        func: (...args: any[]) => unknown; args: unknown[]}): Promise<{result?: unknown; documentId?: string}[]>};
}
export class Refusal extends Error { constructor(readonly code: PrepareRefusal) { super(code); } }

interface Record {source: Source; tabId: number; documentId: string; origin: string; document: string; factsDigest: string; facts: string; submitMethod: FormMethod | null}
/** `ran: false`: refused before Chrome was asked. `dispatched: false`: certainly nothing happened in the page. */
class InjectionError extends Error { constructor(readonly ran: boolean, readonly dispatched: boolean) { super('injection'); } }
const originOf = (url: string | undefined) => { try { return new URL(url ?? '').origin; } catch { return undefined; } };

/** One per service worker, for all sites. Prepared records are only in memory: a fill after a restart
 * is refused, and local code prepares again. */
export class Filler {
    private readonly session = randomHex(16);
    private readonly records = new Map<string, Record>();
    constructor(private readonly chrome: FillChrome, private readonly store: PasswordStore, private readonly now: () => number = Date.now) {}

    async prepare(source: Source, request: PrepareRequest): Promise<Prepared> {
        const tabs = await this.chrome.tabs.query({url: sites[source].map(origin => origin + '/*')});
        // A discarded or frozen tab would not answer; the marked one was used a moment ago.
        const seen = await Promise.all(tabs.filter(tab => !tab.discarded && !tab.frozen).map(tab => this.look(tab.id!, {frameIds: [0]}, request.mark).catch(() => undefined)));
        const marked = seen.filter(tab => tab?.marked && (sites[source] as readonly string[]).includes(tab.origin)), tab = marked[0];
        if (!tab || marked.length > 1) throw new Refusal('tab-not-found');
        if (tab.hidden) throw new Refusal('hidden-tab');
        const {fields, mode, submit, world} = request, targets = randomHex(16), place = {tabId: tab.tabId, documentId: tab.documentId, origin: tab.origin};
        const confirm = Object.fromEntries(Object.keys(fields).map(role => [role, randomHex(16)])) as Prepared['confirm'];
        const reply = await this.page(place, {op: 'prepare', origin: tab.origin, handle: targets, fields, mode, submit, world, mark: marks.confirm, confirm}).catch(() => { throw new Refusal('document-changed'); });
        if (!reply.ok) throw new Refusal(reply.code);
        const {facts, submitMethod} = reply.result as {facts: string; submitMethod: FormMethod | null};
        const factsDigest = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(facts))), document = randomHex(16);
        this.records.set(targets, {...place, source, document, factsDigest, facts, submitMethod});
        return {session: this.session, document, targets, facts: JSON.parse(facts) as CredentialFacts, factsDigest, submitMethod, confirm};
    }

    /** `request.secret` is emptied by the caller. */
    async fill(source: Source, request: FillRequest): Promise<FillResult> {
        const unfilled = (stage: FillResult['stage']): FillResult => ({filled: false, submitted: 'not-dispatched', stage});
        const record = this.records.get(request.targets);
        this.records.delete(request.targets);
        if (!record || record.source !== source || request.grant !== this.session || record.factsDigest !== request.factsDigest) return unfilled('refused');
        if (record.document !== request.document) return unfilled('changed');
        const tab = await this.look(record.tabId, {documentIds: [record.documentId]}).catch(() => undefined);
        // For a document that was left but is still cached, Chrome runs the script in the tab's current one.
        if (tab?.documentId !== record.documentId) return unfilled('changed');
        if (tab.hidden || this.now() >= request.expiresAt) return unfilled('refused');
        // Stored before anything reaches the page, apart from the ticket's own record in `sealed.ts`.
        if (!await this.store.claim([`fill:${source}:${request.actionId}`])) return unfilled('suppressed');

        const {secret} = request, {facts, submitMethod} = record, {mode, submit, world} = JSON.parse(facts) as CredentialFacts;
        const base = {origin: record.origin, handle: request.targets, facts, submitMethod};
        const page = async (step: PageRequest) => { const reply = await this.page(record, step, step.op === 'clear' ? undefined : request.expiresAt); if (!reply.ok) throw new InjectionError(true, false); return reply.result; };
        // `unsent`: the submit was certainly not clicked, so the fields are emptied even when the button
        // was replaced or the ticket has expired. After a possible click only what still fits is.
        let wrote = false, filled = false, dispatched = false;
        const clear = async (unsent = true) => { try { await page({...base, op: 'clear', unsent, wrote}); } catch { /* best effort, no credential */ } };
        try {
            if (world === 'ISOLATED') {
                dispatched = submit === 'click';
                const state = await page({...base, op: 'fill', secret});
                if (state === 'dispatched') return {filled: true, submitted: 'dispatched', stage: 'done'};
                if (state === 'filled') return {filled: true, submitted: 'not-dispatched', stage: 'done'};
                await clear();
                return unfilled(state === 'not-filled' ? 'fill' : 'changed');
            }
            // Three calls instead of one. If Chrome stops the service worker between them, the values stay
            // in the fields, unsent; today's browser extension has the same limit.
            const tagged = {mark: marks.fill, tag: randomHex(16)};
            if (await page({...base, op: 'tag', ...tagged}) !== 'tagged') return unfilled('changed');
            wrote = true;
            const state = await this.inject(record, 'MAIN', passwordMain, {...tagged, mode, facts, secret} satisfies MainRequest, request.expiresAt)
                .catch((error: InjectionError) => { wrote = error.ran && error.dispatched; throw error; });
            // Any other answer comes before the first write.
            if (state !== 'filled') return unfilled('fill');
            if (await page({...base, op: 'verify', ...tagged, secret}) !== 'verified') { await clear(); return unfilled('changed'); }
            filled = true;
            if (submit === 'none') return {filled: true, submitted: 'not-dispatched', stage: 'done'};
            dispatched = true;
            if (await page({...base, op: 'submit'}) === 'dispatched') return {filled: true, submitted: 'dispatched', stage: 'done'};
            await clear();
            return {filled, submitted: 'not-dispatched', stage: 'changed'};
        } catch (error) {
            const {ran = true, dispatched: reached = true} = error as Partial<InjectionError>, maybe = dispatched && reached;
            await clear(!maybe || !ran);
            return {filled, submitted: maybe ? 'unknown' : 'not-dispatched', stage: maybe ? 'submit' : 'fill'};
        }
    }

    /** A tab opened for a hidden read reports itself visible or focused while it is not the selected
     * one; an ordinary background tab reports neither. */
    private async look(tabId: number, target: {frameIds: [0]} | {documentIds: [string]}, mark = '') {
        const {active} = await this.chrome.tabs.get(tabId);
        const [row] = await this.chrome.scripting.executeScript({target: {tabId, ...target}, injectImmediately: true, world: 'ISOLATED', func: look, args: [marks.tab, mark]});
        const page = row!.result as ReturnType<typeof look>;
        return {tabId, documentId: row!.documentId!, marked: page.marked, origin: page.origin, hidden: !active && (page.visible || page.focused)};
    }
    private page(place: Place, request: PageRequest, until?: number): Promise<PageReply> { return this.inject(place, 'ISOLATED', passwordPage, request, until) as Promise<PageReply>; }
    /** Runs in exactly the prepared document, or not at all. */
    private async inject(place: Place, world: 'ISOLATED' | 'MAIN', func: (request: any) => unknown, request: PageRequest | MainRequest, until = Infinity): Promise<unknown> {
        const tab = await this.chrome.tabs.get(place.tabId).catch(() => undefined);
        if (!tab || tab.pendingUrl || originOf(tab.url) !== place.origin || this.now() >= until) throw new InjectionError(false, true);
        let rows: {result?: unknown; documentId?: string}[];
        try { rows = await this.chrome.scripting.executeScript({target: {tabId: place.tabId, documentIds: [place.documentId]}, injectImmediately: true, world, func, args: [request]}); }
        catch (error) {
            // Chrome refuses an unknown document before anything runs.
            const absent = /no document with id/i.test(String((error as Error)?.message ?? error));
            throw new InjectionError(!absent, !absent);
        }
        if (rows.length !== 1 || rows[0]!.documentId !== place.documentId || !rows[0]!.result) throw new InjectionError(true, true);
        return rows[0]!.result;
    }
}
type Place = Pick<Record, 'tabId' | 'documentId' | 'origin'>;
