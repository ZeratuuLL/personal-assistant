/** Alaska's account adapter for the shared airline sign-in flow (account/flow.ts), built from
 * the local recognition in account-page.ts. It reads and acts only on the bound page it is given;
 * credentials go into the targets it names only through the signed worker's channel. */
import type {AccountControl, AirlineAccountAdapter, BoundPage, CredentialStep, IdentityObservation, SignInPage, SignInTargets, SubmissionOutcome, TargetRefusal} from '../../account/sign-in.js';
import {AlaskaTab} from './page.js';
import {noteShownPage} from '../../account/evidence.js';
import {accessBlocked} from '../../account/site-block.js';
import {alaskaAccountState, alaskaHeadings, alaskaIdentityDigests, alaskaSignOut, alaskaTraceUnrecognized} from './account-page.js';

export const alaskaEntryUrl = 'https://www.alaskaair.com/search/';
export const alaskaLoginUrl = 'https://www.alaskaair.com/account/login';
const authOrigin = 'https://auth0.alaskaair.com';
const forms: readonly SignInPage[] = ['identifier', 'password', 'credentials'];

async function state(page: BoundPage) {
    const reading = await alaskaAccountState(AlaskaTab.fromPage(page));
    noteShownPage(page, reading.shown);
    return {...reading, page: (reading.state === 'submitted' ? 'unknown' : reading.state) as SignInPage};
}
/** The page the flow is told about: a site block ends it as `access-blocked` (account/site-block.ts). */
async function shownPage(page: BoundPage) {
    const reading = await state(page);
    if (reading.blocked) throw accessBlocked();
    return reading;
}

export const alaskaAccountAdapter: AirlineAccountAdapter<'alaska'> = {
    source: 'alaska',
    urls: {entry: alaskaEntryUrl, login: alaskaLoginUrl},
    // The identity proof is a sealed request read and its digest.
    classes: ['request', 'observe'],
    async recognize(page: BoundPage): Promise<SignInPage> {
        return (await shownPage(page)).page;
    },
    signInTexts: async (page, shown) => ({...shown, headings: shown.headings?.length ? shown.headings : await alaskaHeadings(AlaskaTab.fromPage(page))}),
    /** personId from the sealed /search/__data.json, one salted digest per salt, through
     * the `person` digest field declared in the Alaska policy, after the `user` field is
     * classified. 'signed-out' is only an explicit null user: the flow confirms its first read
     * over Alaska's check window (account/flow.ts `confirmAlaskaIdentity`). It reads with the
     * `request` and `observe` classes declared above. */
    async identity(page: BoundPage, salts: readonly string[]): Promise<IdentityObservation> {
        return alaskaIdentityDigests(AlaskaTab.fromPage(page), [...salts]);
    },
    async traceUnrecognized(page: BoundPage): Promise<void> {
        await alaskaTraceUnrecognized(AlaskaTab.fromPage(page));
    },
    async targets(page: BoundPage, step: CredentialStep): Promise<SignInTargets | TargetRefusal> {
        // A form that became a block page keeps the typed `access-blocked` refusal (r35 review).
        const reading = await shownPage(page);
        if (!forms.includes(reading.page)) return {refused: 'unusable'};
        if (reading.page !== step) return {refused: 'changed'};
        // TODO(interface: identifier-only targets): CredentialTargets requires a password target,
        // so an identifier-first page cannot be named. Alaska's observed live form is combined.
        if (step === 'identifier' || !reading.password || !reading.submit) return {refused: 'unusable'};
        return {targets: {...reading.username ? {username: reading.username} : {}, password: reading.password, submit: reading.submit},
            mode: 'native-set', submit: 'click', world: 'ISOLATED'};
    },
    async classifySubmission(page: BoundPage, _step: CredentialStep): Promise<SubmissionOutcome> {
        const {page: shown} = await shownPage(page);
        if (shown === 'signed-in' || shown === 'verification-required' || shown === 'credential-rejected' || shown === 'site-error') return shown;
        if (forms.includes(shown)) return 'next-step';
        // Still at the sign-in service with nothing recognised: its redirect is under way.
        if (shown === 'unknown' && page.origin === authOrigin) return 'pending';
        return 'unknown';
    },
    async control(page: BoundPage, control: AccountControl): Promise<'performed' | 'absent'> {
        // Opening sign-in is a navigation to the login address (the flow's fallback); Alaska has
        // no remembered-account chooser.
        if (control !== 'sign-out') return 'absent';
        return await alaskaSignOut(AlaskaTab.fromPage(page)) === 'submitted' ? 'performed' : 'absent';
    },
};
