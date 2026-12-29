/** The page behind a hotel sign-in that did not succeed, for the local evidence file
 * (domain_api/sign-in-evidence.ts, which redacts and bounds everything it writes and adds the traced
 * sign-in steps).
 *
 * A capture is diagnostics only: it reads, on the driver's own grant and beside the flow, never through
 * the flow's page guard. The flow does not wait for it; only a sign-in that has already failed gives it
 * `finalReadMs` before the tab is closed. It never throws: a page that cannot be read is a record that
 * says so. */
import type {CommandParams, CommandResults, ReadRow} from '../../../browser-extension/src/primitives/wire.js';
import {writeSignInEvidence, type SignInPageFacts} from '../../../domain_api/sign-in-evidence.js';

type PageCommand = 'tab.state' | 'document.bind' | 'dom.read';
/** The part of a grant a capture uses. */
export interface SignInPageGrant {call<C extends PageCommand>(command: C, params: CommandParams[C], options?: {timeoutMs?: number}): Promise<CommandResults[C]>}
/** Where the driver last looked during this sign-in. A known `document` is read at once, so a page the
 * flow is about to navigate away from is still read. */
export interface SignInPageAt {
    grant: SignInPageGrant; tab: string; document?: string;
    /** The HTTP status of the site's own sign-in response, when the driver observed one. */
    httpStatus?: number;
}
export interface SignInSighting {source: string; step: string; reason: string; state?: string}

const readMs = 3000;
/** How long a failed sign-in waits for its last page read. */
export const finalReadMs = 1000;
const attribute = (row: ReadRow, name: string) => row.attributes?.find(a => a.name === name)?.value ?? '';

const headings = 'h1,h2,h3', buttons = 'button,[role="button"],input[type="submit"]';
/** Headings and buttons outside the site header (which greets the member and shows the balance), except
 * a form there (IHG's sign-in form), and alerts anywhere. Never Marriott's member panel (`notMember`),
 * and never another input: its `value` attribute can hold a remembered username. */
export const signInPageSelector = `:is(:is(${headings},${buttons}):not(:is(header,nav,[role="banner"]) *),form :is(${headings},${buttons}),`
    + ':is([role="alert"],[role="status"],[aria-live="assertive"],[aria-live="polite"],[class*="error" i],[class*="alert" i]):not(html,body,main,form,input,select,textarea))'
    + ':not(#member-panel-dialog,#member-panel-dialog *,[class*="member-points" i],[class*="member-points" i] *)';
const pageRead = {path: [{css: signInPageSelector}], fields: ['text', 'tag', 'visible', 'attributes'], attributes: ['role', 'aria-live', 'class', 'aria-label', 'value'],
    text: 'rendered', limit: 200, maxText: 600} satisfies Omit<CommandParams['dom.read'], 'document'>;

/** The page's visible alerts, headings and button labels. A member's own account page is not a sign-in
 * page and shows the balance: only its alerts are taken. */
export function signInPageFacts(rows: readonly ReadRow[], url: string | null): SignInPageFacts {
    const alerts: string[] = [], titles: string[] = [], labels: string[] = [];
    for (const row of rows) {
        if (row.visible === false) continue;
        const tag = row.tag?.toLowerCase() ?? '', role = attribute(row, 'role'), text = row.text?.trim() ?? '';
        const button = tag === 'button' || tag === 'input' || role === 'button';
        if (button) labels.push(text || (tag === 'input' ? attribute(row, 'value') : '') || attribute(row, 'aria-label'));
        else if (/^h[1-3]$/.test(tag)) titles.push(text);
        if (!button && (role === 'alert' || role === 'status' || attribute(row, 'aria-live') || /error|alert/i.test(attribute(row, 'class')))) alerts.push(text);
    }
    const account = url !== null && /account|profile/i.test(new URL(url).pathname);
    return {url, alerts, headings: account ? [] : titles, buttons: account ? [] : labels};
}

/** The tab as it stands: the known document first, else the one the tab shows now. */
async function read(at: SignInPageAt): Promise<{page?: SignInPageFacts; details?: string[]}> {
    const options = {timeoutMs: readMs}, rowsOf = (document: string) => at.grant.call('dom.read', {document, ...pageRead}, options).then(result => result.rows);
    const state = at.grant.call('tab.state', {tab: at.tab}, options), known = at.document ? rowsOf(at.document).catch(() => undefined) : undefined;
    const {href, page, pending} = await state;
    const rows = await known ?? (page === 'policy' ? await at.grant.call('document.bind', {tab: at.tab}, options).then(bound => rowsOf(bound.document)).catch(() => undefined) : undefined);
    return rows ? {page: signInPageFacts(rows, href)} : {page: {url: href}, details: [`page unread: ${pending ? 'loading' : page}`]};
}

/** Records one sighting; settles once it is written and never rejects. Without `at` there is no page. */
export async function recordSignInPage(sighting: SignInSighting, at?: SignInPageAt): Promise<void> {
    const seen = at ? await read(at).catch(() => ({details: ['page unread: tab gone or browser disconnected']})) : {};
    writeSignInEvidence({...sighting, ...seen, httpStatus: at?.httpStatus});
}
