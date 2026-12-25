/** The shared local sign-in interfaces (requirement 0, plan-6-final M-account). Each of the six
 * per-source account adapters implements one: the airlines in
 * flight-harness/src/providers/<airline>/, the chains in hotel-harness/src/providers/<chain>/.
 *
 * An adapter holds every source-specific piece of sign-in: selectors, page copy, page
 * recognition, the account check and which page elements a credential goes into. It reads and
 * acts only through the bound page it is given (browser-primitives v1, g0-contract.md). It never
 * opens tabs, waits for readiness, handles a credential value or decides when to submit: the
 * shared orchestration (./flow.ts for the airlines) does that, and the signed worker releases the
 * secret by sealed ticket (./credential-entry.ts).
 *
 * Adapters import these types from here, never from the primitive client module or the policy
 * loader (the UX-0 audit refuses those imports in provider directories). */
import type {PrimitiveGrant} from '../../../browser-extension/src/primitives/client.js';
import type {CommandClass, CredentialTargets} from '../../../browser-extension/src/primitives/wire.js';
import type {ShownFacts} from './evidence.js';
import type {AccountProof} from '../../../flight-transport/src/account-protocol.js';

/** A command class a grant may hold (tab, read, act, observe, request, credential). */
export type PrimitiveClass = CommandClass;
/** Calls on one grant. The orchestration owns the grant's lifetime; an adapter only calls. */
export type PageGrant = Pick<PrimitiveGrant, 'id' | 'call'>;
/** One bound top document in an owned tab (`document.bind`). Valid until the document changes:
 * a read on a replaced document fails `document-changed`, and the orchestration binds again. */
export interface BoundPage {readonly grant: PageGrant; readonly tab: string; readonly document: string; readonly origin: string}

/** Signed-in and signed-out recognition: what the bound page shows, as the closed states the
 * shared flow decides on. `login-entry` is a page offering a sign-in control without a form;
 * `credentials` is one form holding both the identifier and the password. */
export const signInPages = ['signed-in', 'login-entry', 'identifier', 'password', 'credentials', 'credential-field-unusable',
    'verification-required', 'credential-rejected', 'site-error', 'unknown'] as const;
export type SignInPage = typeof signInPages[number];

/** The account check. `digests[i]` is `sha256(salts[i] + '\0' + identifier)`, computed in the page
 * (`dom.read` digest or `network.digest`), so the identifier never reaches local code; each digest
 * is compared locally with a saved proof that used the same salt. The adapter selects and
 * normalizes the exact value its existing proofs hashed. */
/** `reason` (r35): why an identity is unavailable, when the read knows: the site answered that no one is
 * signed in ('unauthenticated', Delta's 401), or the request failed ('network'). */
export type IdentityObservation = {state: 'authenticated'; digests: string[]} | {state: 'signed-out'} | {state: 'unavailable'; reason?: UnavailableReason};
export type UnavailableReason = 'unauthenticated' | 'network';

/** Which credential a step enters: the identifier alone, the password alone, or both in one form. */
export type CredentialStep = 'identifier' | 'password' | 'credentials';
/** The sign-in targets the signed worker authorizes: node handles from this bound document.
 * `credential.prepare` registers and redacts them and returns the mechanical facts the worker
 * checks (origin, input types, form action and formaction, world). `world: 'MAIN'` only where the
 * source's form needs it today. */
export interface SignInTargets {targets: CredentialTargets; mode: 'native-set' | 'keys'; submit: 'click' | 'none'; world: 'ISOLATED' | 'MAIN'}
/** No usable targets: the form is not there as expected (`unusable`) or the page changed (`changed`). */
export type TargetRefusal = {refused: 'unusable' | 'changed'};

/** The post-submit page: `pending` while the submission's own navigation or response is still
 * under way; `next-step` when the site shows a sign-in form again (the next credential step, or
 * the same form), which the flow then recognizes with `recognize`; the others as in
 * `SignInPage`. A form that stays after a password submission is never answered again: the flow
 * hands the tab to the person. */
export type SubmissionOutcome = 'signed-in' | 'pending' | 'next-step' | 'verification-required' | 'credential-rejected' | 'site-error' | 'unknown';

/** The four sign-in interfaces every account adapter implements. */
export interface SignInAdapter<S extends string = string> {
    readonly source: S;
    /** Signed-in / signed-out recognition on a bound page. Read-only. */
    recognize(page: BoundPage): Promise<SignInPage>;
    /** The account check: one digest per salt, read in one observation. Read-only. */
    identity(page: BoundPage, salts: readonly string[]): Promise<IdentityObservation>;
    /** Names the sign-in targets for this step. Read-only: preparation and entry follow. */
    targets(page: BoundPage, step: CredentialStep): Promise<SignInTargets | TargetRefusal>;
    /** Classifies the page after a dispatched submission. Read-only. */
    classifySubmission(page: BoundPage, step: CredentialStep): Promise<SubmissionOutcome>;
}

/** A page control the airline flow may use besides credential entry: open the sign-in form from
 * an entry page, sign out of another session, or choose the remembered account. Each is one
 * effect on the bound page; `absent` means the control was not there and nothing was done.
 * `password` (select-account only): the page is a recognized password-only form with no usable
 * account switch; nothing was done, and the person can still sign in there. */
export type AccountControl = 'open-login' | 'sign-out' | 'select-account';
/** An airline account adapter (Alaska, Delta, United). */
export interface AirlineAccountAdapter<S extends 'alaska' | 'delta' | 'united' = 'alaska' | 'delta' | 'united'> extends SignInAdapter<S> {
    /** Locally built addresses inside the source's policy documents: the first page an account
     * flow opens, and the sign-in form. */
    readonly urls: {entry: string; login: string};
    /** Classes beyond the flow's own (tab, read, act, credential) that this adapter's reads
     * need, e.g. `observe` and `request` for an identity check made through site responses. */
    readonly classes?: readonly PrimitiveClass[];
    control?(page: BoundPage, control: AccountControl): Promise<'performed' | 'absent' | 'password'>;
    /** `proof`: the saved account's. United names no password target on a page that shows any other account. */
    targets(page: BoundPage, step: CredentialStep, proof?: AccountProof): Promise<SignInTargets | TargetRefusal>;
    /** United: whose account a password step shows (`none`, `saved`, or why the page proves none). Read-only. */
    shownAccount?(page: BoundPage, proof: AccountProof | undefined): Promise<string>;
    /** United, after the account switch: whether the form's number field is empty. Read-only. */
    numberFieldEmpty?(page: BoundPage): Promise<boolean>;
    /** The visible texts of the page's sign-in part, added to the ones recognition noted. For the evidence
     * only (account/evidence.ts): read when a record is about to be written, bounded there. */
    signInTexts?(page: BoundPage, shown: ShownFacts): Promise<ShownFacts>;
    /** Alaska: one value-free trace point (the URL path and the recognizer counts) when an
     * account flow ends on a page it did not recognize. Read-only. */
    traceUnrecognized?(page: BoundPage): Promise<void>;
}
/** A hotel chain account adapter (Hilton, IHG, Marriott). The hotel connector's recovery
 * orchestration drives it; only the interfaces are shared. */
export interface ChainAccountAdapter<S extends 'hilton' | 'ihg' | 'marriott' = 'hilton' | 'ihg' | 'marriott'> extends SignInAdapter<S> {
    readonly urls: {entry: string; login: string};
    /** Classes beyond the orchestration's own that this adapter's reads need. */
    readonly classes?: readonly PrimitiveClass[];
}

/** Constant-time comparison of two lowercase hex digests. */
export function sameDigest(a: string, b: string): boolean {
    if (a.length !== 64 || b.length !== 64) return false;
    let different = 0;
    for (let i = 0; i < 64; i++) different |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return different === 0;
}
