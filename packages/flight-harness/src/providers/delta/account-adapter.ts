/** Delta's `AirlineAccountAdapter` for the shared sign-in flow (flight-harness/src/account), and
 * the account checks the primitive Delta search runs before and after its capture. Every Delta
 * rule is in ./account.ts; this file maps it onto the shared interfaces. */
import type {AccountCheck, AccountProof} from '../../../../flight-transport/src/account-protocol.js';
import type {CredentialTargets} from '../../../../browser-extension/src/primitives/wire.js';
import {performPrimitiveAccount, type PrimitiveAccountOptions} from '../../account/flow.js';
import {sameDigest, type AirlineAccountAdapter, type BoundPage, type SignInPage, type SubmissionOutcome} from '../../account/sign-in.js';
import {flightTrace} from '../../flight-trace.js';
import {accessBlocked} from '../../account/site-block.js';
import {deltaHomeUrl, deltaIdentity, deltaLoginUrl, deltaPopupTexts, inspectDeltaAccount, openDeltaLogin, signOutDelta, type DeltaAccountPage} from './account.js';
import {evidenceRead, noteShownPage} from '../../account/evidence.js';
import {primitiveDom, type DeltaDom} from './dom.js';
import type {DeltaAccountChecks} from './search.js';
import type {DeltaTab} from './session.js';
import {sampleOrUnknown, visitorControl, visitorOutcome, visitorPage} from '../visitor-sample.js';

/** The bound page as a DeltaDom; path and readiness come from the tab's state. */
function pageDom(page: BoundPage): DeltaDom {
    return primitiveDom(page.grant, page.document, async () => {
        const state = await page.grant.call('tab.state', {tab: page.tab});
        const url = state.href ? new URL(state.href) : null;
        return {origin: url?.origin ?? page.origin, pathname: url?.pathname ?? '', readyState: state.status === 'complete' && !state.pending ? 'complete' : 'loading'};
    });
}
/** Recognition of the bound page; its visible texts are noted for the sign-in evidence. */
async function inspect(page: BoundPage): Promise<DeltaAccountPage> {
    const dom = pageDom(page), seen = await inspectDeltaAccount(dom), shown = seen.shown;
    noteShownPage(page, shown);
    // Only a page that is or answers a sign-in is worth the second read.
    if (shown && (shown.alerts.length || seen.targets)) noteShownPage(page, await evidenceRead(() => deltaPopupTexts(dom, shown)));
    return seen;
}
/** Delta's login popup holds the identifier and the password in one form: the combined form
 * ('credentials'), whose targets name both fields, so the saved identifier goes in beside the
 * password. A form with a password field alone stays 'password', which the shared flow types into
 * only after its own identifier step (r35 review). The empty homepage login component is a broken
 * entry point, never signed-out evidence: the flow treats it as unknown and opens the login page.
 * A site block page is not a sign-in page; `shownPage` ends the flow on it, in every adapter call. */
function signInPage(seen: DeltaAccountPage): SignInPage {
    if (seen.state === 'password' && seen.targets?.username !== undefined) return 'credentials';
    return seen.state === 'login-entry-unavailable' || seen.state === 'access-denied' ? 'unknown' : seen.state;
}
/** The page the flow is told about: a site block ends it as `access-blocked` (account/site-block.ts). */
function shownPage(seen: DeltaAccountPage): SignInPage {
    if (seen.state === 'access-denied') throw accessBlocked();
    return signInPage(seen);
}

// `classes`: the extra grant classes the identity read needs (request.send, network.digest); the shared
// flow unions them into its grant once M-account adds the optional field.
export const deltaAccountAdapter: AirlineAccountAdapter<'delta'> & {readonly classes: readonly ('request' | 'observe')[]} = {
    classes: ['request', 'observe'],
    source: 'delta',
    urls: {entry: deltaHomeUrl, login: deltaLoginUrl},
    async recognize(page) {
        const seen = await inspect(page), shown = shownPage(seen);
        // An unknown page names its closed reason and value-free counts (diagnostics only).
        if (shown === 'unknown') flightTrace('sign-in', 'delta-page-unknown', 'point', {source: 'delta', cause: seen.reason ?? 'entry-unavailable', ...(seen.counts ? {counts: seen.counts} : {})});
        return shown;
    },
    async identity(page, salts) {
        return deltaIdentity(page.grant, page.document, salts);
    },
    async targets(page, step) {
        // A form that became a block page keeps the typed `access-blocked` refusal, never an
        // unusable field the flow could hand to the person (r35 review).
        const seen = await inspect(page), shown = shownPage(seen);
        if (!seen.targets) return {refused: 'unusable'};
        if (shown !== step) return {refused: 'changed'};
        const {username, password, submit} = seen.targets;
        // The identifier-only step prepares the identifier alone; the password step both fields.
        const targets: CredentialTargets = step === 'identifier' ? {username, submit} : {...(username ? {username} : {}), password, submit};
        return {targets, mode: 'native-set', submit: 'click', world: 'ISOLATED'};
    },
    async classifySubmission(page) {
        // After a submission Delta leaves through the login popup or signin.delta.com and comes
        // back to www.delta.com (C2): pages in transit are pending, never a cancellation.
        const seen = await inspect(page), shown = shownPage(seen);
        const outcomes: Record<SignInPage, SubmissionOutcome> = {
            'signed-in': 'signed-in', identifier: 'next-step', password: 'next-step', credentials: 'next-step', 'login-entry': 'pending', unknown: 'pending',
            'verification-required': 'verification-required', 'credential-rejected': 'credential-rejected', 'site-error': 'site-error', 'credential-field-unusable': 'unknown',
        };
        // real-fl4: value-free signals of each post-submission read: the outcome, the page and its
        // unknown reason, which alert pattern matched, and the alert and button counts. Never text.
        flightTrace('sign-in', 'delta-submission', 'point', {source: 'delta',
            cause: `${outcomes[shown]}.${shown}${seen.reason ? `.${seen.reason}` : ''}.alert-${seen.signals?.alertClass ?? 'none'}`, ...(seen.signals ? {counts: seen.signals.counts} : {})});
        return outcomes[shown];
    },
    async control(page, control) {
        if (control === 'select-account') return 'absent';
        const dom = pageDom(page);
        return (control === 'open-login' ? await openDeltaLogin(dom) : await signOutDelta(dom)) === 'submitted' ? 'performed' : 'absent';
    },
};

type Client = Parameters<typeof performPrimitiveAccount>[1];
export interface DeltaAccountCheckOptions {
    client: Client;
    profile: string;
    expected: AccountProof;
    secondaryExpected?: AccountProof;
    operation: string;
    placement?: PrimitiveAccountOptions['placement'];
}

/** The search's account checks: they only check, never recover. `before` runs the shared account
 * check in its own owned tab; `after` re-reads the account on the search's own tab on the home
 * page and compares it with the saved proof, as the legacy search did. A signed-out session ends
 * the search with its account outcome; credential recovery is the coordinator's separate
 * `recover` step, run outside the flight profile lock, after which the search is retried. */
/** A signed-out search (route-search.ts): no account proof is read before or after, and none is
 * ever signed in or out; its prices are labelled a visitor's. The search takes one sample of the
 * home page instead (`visitor`, visitor-sample.ts), never in a loop. */
export const deltaSignedOutChecks: DeltaAccountChecks = Object.freeze({
    before: async () => ({status: 'authenticated', verified: true} as const),
    after: async () => ({status: 'authenticated', verified: true} as const),
    visitor: async (tab: DeltaTab) => visitorOutcome('delta', await sampleOrUnknown(async () => {
        const dom = pageDom(await tab.boundPage());
        const [seen, facts, controls] = [await inspectDeltaAccount(dom), await dom.page(), await dom.query('button,a,[role="button"]', undefined, true)];
        return {page: visitorPage(seen.state), complete: facts.readyState === 'complete', controls: controls.map(c => visitorControl(c.text, c.visible))};
    })),
});
export function deltaAccountChecks(adapter: AirlineAccountAdapter<'delta'>, options: DeltaAccountCheckOptions): DeltaAccountChecks {
    const refused = (status: 'signed-out' | 'contract-unobserved' | 'identity-mismatch'): AccountCheck => ({status, stage: 'identity', lastPageState: 'unobserved'});
    return {
        async before(_tab, signal) {
            const scope = {source: 'delta' as const, profile: options.profile, expected: options.expected, ...(options.secondaryExpected ? {secondaryExpected: options.secondaryExpected} : {})};
            // No credential channel: a check can never enter credentials.
            const result = await performPrimitiveAccount({action: 'check', ...scope}, options.client, adapter, undefined, signal, {operation: options.operation, ...(options.placement ? {placement: options.placement} : {})});
            if (!('status' in result)) return refused('contract-unobserved');
            if (result.status === 'authenticated') return {status: 'authenticated', verified: true};
            return {status: result.status, stage: result.stage, lastPageState: result.lastPageState};
        },
        async after(tab: DeltaTab) {
            const page = await tab.boundPage();
            const seen = await adapter.identity(page, [options.expected.salt]);
            if (seen.state === 'signed-out') return refused('signed-out');
            if (seen.state !== 'authenticated') return refused('contract-unobserved');
            return sameDigest(seen.digests[0]!, options.expected.identityDigest) ? {status: 'authenticated', verified: true} : refused('identity-mismatch');
        },
    };
}
