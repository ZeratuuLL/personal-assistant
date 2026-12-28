/** What the flight and hotel code exchange with the password extension's local side. Types only.
 *
 * One sign-in, on a site that is on: `passwordRoute` once; `createFence` around the shared grant;
 * `openPasswordSide`; per step `side.prepare` and then `enter` of the channel; `side.close` at the end.
 * Open and close it while the browser lane or operation of the site is held: that is what keeps two
 * sign-ins off the site's one port.
 * Nothing here falls back to the browser extension's own credential commands. */
import type {PrimitiveGrant} from '../../../browser-extension/src/primitives/client.js';
import type {InstallationTarget} from '../../../browser-extension/src/installation-target.js';
import type {CredentialFacts, FormMethod, PrepareRefusal, Source} from '../protocol.js';

export type PasswordRoute = 'password-extension' | 'browser-extension';

/** Why the password extension cannot be used now. Nothing was filled; the person signs in instead.
 * `not-connected`: the extension did not dial in, or its connection ended. `port-in-use`: another
 * program holds the site's port. */
export type UnavailableReason = 'not-installed' | 'not-paired' | 'worker-update-required' | 'port-in-use' | 'not-connected' | 'cancelled';
export interface Unavailable {unavailable: UnavailableReason}

export interface OpenOptions {
    source: Source; signal: AbortSignal;
    /** Longest wait for the extension to dial in. */
    waitMs?: number;
}

/** One step's elements, as the browser extension's handles, and how they are filled: the shape the
 * sign-in adapters already return, with the page it belongs to. */
export interface SignInStep {
    grant: Pick<PrimitiveGrant, 'call'>; document: string;
    targets: {username?: string; password?: string; submit?: string};
    mode: 'native-set' | 'keys'; submit: 'click' | 'none'; world: 'ISOLATED' | 'MAIN';
    /** Makes the form a POST form (`submitByPost`). Runs before any mark; its failure is the caller's own. */
    post?: () => Promise<unknown>;
}

/** The password extension's own names for the entry. Spread into `CredentialEntryRequest`, or into
 * `HotelCredentialEntryRequest`, whose `prepared` has the same fields. */
export interface EntryIdentity {
    grant: string; document: string;
    prepared: {document: string; targets: string; facts: CredentialFacts; factsDigest: string};
}
/** A step every element of which the password extension confirmed. */
export interface PreparedStep {
    /** The browser extension's document, for the caller's own checks of the page. */
    document: string;
    facts: CredentialFacts; submitMethod: FormMethod | null;
    entry: EntryIdentity;
}
/** Nothing was filled. `changed`: the page is no longer the one the handles came from, so looking
 * again may help; otherwise this page cannot be filled as asked. */
export interface StepRefusal {
    refused: PrepareRefusal | 'stale-handle' | 'tab-gone' | 'not-confirmed' | 'invalid-answer' | 'refused';
    changed: boolean;
}

export interface PasswordSide {
    readonly source: Source;
    /** The pairing the signed worker uses. */
    readonly installationId: string;
    /** Marks the elements, lets the password extension find them and checks that it found the same.
     * Reads that need a field's value come before this: from here on the browser extension withholds
     * the inputs of this document. A failure of the grant itself (connection, cancellation) is thrown,
     * as from any other call. */
    prepare(step: SignInStep): Promise<PreparedStep | StepRefusal | Unavailable>;
    /** Carries one frame of the signed worker. */
    relay(frame: unknown, signal: AbortSignal): Promise<unknown>;
    close(): Promise<void>;
}

/** Refuses acting commands on every wrapped grant once the password extension may have sent a form
 * without saying so, as the browser extension did when it filled itself. An entry that is unknown only
 * because the worker's receipt is missing does not close it. Reads and cleanup pass. */
export interface Fence {
    /** Everything that uses the grant must use the wrapped one. Several views may share one fence. */
    wrap(grant: PrimitiveGrant): PrimitiveGrant;
    trip(): void;
    readonly tripped: boolean;
}

export interface EntryOptions {
    /** The browser installation the accessor is started for, as on the other route. */
    target: InstallationTarget | undefined;
    /** Tripped before the entry returns, when the extension's own outcome is unknown. */
    fence: Fence;
    /** The profile directory; the standard layout when absent. */
    directory?(source: string, profile: string): string;
}
