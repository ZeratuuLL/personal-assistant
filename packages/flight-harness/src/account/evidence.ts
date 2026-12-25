/** What the airline sign-in flow keeps for a reader when a sign-in does not succeed
 * (domain_api/sign-in-evidence.ts writes and redacts it). Each adapter notes the alerts, headings and
 * button labels its own recognition just read; more is read only when a record is about to be written:
 * after the password, at a handoff and at the end, never before the flow decided about the saved
 * password. That read is bounded and its failure changes nothing. */
import {writeSignInEvidence, type SignInPageFacts} from '../../../domain_api/sign-in-evidence.js';
import type {PageState} from '../../../flight-transport/src/account-protocol.js';
import type {BoundPage} from './sign-in.js';

export type ShownFacts = Omit<SignInPageFacts, 'url'>;
const noted = new WeakMap<BoundPage, ShownFacts>();
/** An adapter's recognition read of this page: visible texts only, the sign-in form's buttons first. */
export function noteShownPage(page: BoundPage, facts: ShownFacts | undefined): void { if (facts) noted.set(page, facts); }

const structure = new WeakMap<BoundPage, readonly string[]>();
/** Value-free structure of a page part an adapter could not recognize, for that page's next record. */
export function noteStructure(page: BoundPage, facts: readonly string[]): void { structure.set(page, facts); }
export const structureOf = (page: BoundPage): readonly string[] => structure.get(page) ?? [];

/** After the password went in, a page that is still a sign-in page is evidence. */
const signInPages: readonly PageState[] = ['login-entry', 'identifier', 'password', 'credentials', 'submitted', 'credential-field-unusable', 'verification-required', 'credential-rejected', 'site-error'];
export const worthKeepingAfterPassword = (state: PageState, facts: ShownFacts | undefined): boolean => signInPages.includes(state) || !!facts?.alerts?.length;

/** How long a read made only for the evidence may take. */
export const evidenceReadMs = 500;
/** A read made only for the evidence, for a record about to be written: its failure or slowness is no
 * failure of the sign-in. */
export async function evidenceRead<T>(work: () => Promise<T>): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([work(), new Promise<undefined>(resolve => { timer = setTimeout(resolve, evidenceReadMs, undefined); })]); }
    catch { return undefined; }
    finally { clearTimeout(timer); }
}

/** One sign-in's evidence: the page last seen, and the moments it is written. */
export class SignInWatch {
    private last: {state?: PageState; page: SignInPageFacts; httpStatus: number | null} | undefined;
    private kept = '';
    private bound: BoundPage | undefined;
    /** `more`: the adapter's own read of the sign-in part of a page, added to what recognition noted. */
    constructor(private readonly source: string, private readonly more?: (page: BoundPage, shown: ShownFacts) => Promise<ShownFacts>) {}
    /** A page the flow just recognized. `after`: written now, since its alert may not stay. */
    async seen(bound: BoundPage, state: PageState, shown: {url: string | null; status: number | null}, after?: 'after-password' | 'after-switch' | 'human-wait'): Promise<void> {
        const facts = noted.get(bound);
        this.bound = bound;
        this.last = {state, page: {...facts, url: shown.url}, httpStatus: shown.status};
        // After the account switch every new page is kept, with what recognition read and no more reads.
        if (!after || after !== 'after-switch' && !(after === 'human-wait' ? facts?.alerts?.length : worthKeepingAfterPassword(state, facts))) return;
        // The polls see one page many times: it is written again only when what it says changes.
        const said = JSON.stringify([after, state, facts?.alerts, facts?.headings, after === 'after-switch' && structureOf(bound)]);
        if (said === this.kept) return;
        this.kept = said;
        await this.write(after, `page-${state}`, [], after !== 'after-switch');
    }
    /** Runs one adapter read of a page. When it throws (a site block), that page is the one last seen. */
    async on<T>(bound: BoundPage, shown: () => {url: string | null; status: number | null}, work: () => Promise<T>): Promise<T> {
        try { return await work(); }
        catch (error) {
            const {url, status} = shown();
            this.last = {...this.bound === bound && this.last ? {state: this.last.state} : {}, page: {...noted.get(bound), url}, httpStatus: status};
            this.bound = bound;
            throw error;
        }
    }
    /** The page last seen, with why the flow asked for the person or ended. */
    async write(step: string, reason: string, details: readonly string[] = [], read = true): Promise<void> {
        const {bound, last, more} = this, facts = read && bound && more ? await evidenceRead(() => more(bound, noted.get(bound) ?? {})) : undefined;
        writeSignInEvidence({source: this.source, step, reason, ...last, ...last && facts ? {page: {...last.page, ...facts}} : {}, details: [...details, ...bound ? structureOf(bound) : []]});
    }
}
