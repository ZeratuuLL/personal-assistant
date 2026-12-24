/** The human sign-in hooks on a browser-primitives build (hotel connector removal, A1, A6, A7).
 *
 * The harness owns the human wait: it presents the owned tab with `tab.present` during the
 * authorized handoff only, follows `tab.state` and the grant's tab events, keeps the fixed window
 * and bounds its rechecks. When the tab's address changes, or a 30-second slice passes, it asks the
 * chain for one local proof read. The extension adds nothing.
 *
 * Each chain's account adapter implements `PrimitiveHumanHooks`, one instance per operation (it is
 * the operation's `AccountDriver`). The hooks keep no state across operations or chains, so one
 * chain's human wait never delays another's.
 *
 * The chain decides from coverage-checked `dom.read` over the selectors in its own recognition file.
 * Missing or ambiguous evidence is `pending`, never `sign-in`: credential recovery starts only on
 * positive signed-out evidence. */
import type {LocalHotelOperation} from './operation.js';
import type {AccountObservation} from './recovery.js';

/** Why the harness asks for a proof now. `href` is the tab's address from `tab.state`; null means no
 * readable address, which can be an off-policy page as well as a closing tab. Only a confirmed tab
 * removal (`tab-gone` or a removal event) is a closed tab, and the harness handles it itself. */
export interface HumanProofTrigger {
    kind: 'url-changed' | 'slice';
    href: string | null;
}

/** What the chain's local recognition found on the handed-off tab, as it stands. */
export type HumanTabEvidence =
    /** A fresh, identity-bound authenticated proof. Only this ends the human phase. */
    | {state: 'signed-in'; proof: Extract<AccountObservation, {status: 'authenticated'}>}
    /** Positive evidence that the tab is still on the sign-in page, signed out. */
    | {state: 'sign-in'}
    /** Positive evidence of a verification step (challenge) on the tab. */
    | {state: 'challenge'}
    /** Missing, partial (coverage incomplete) or ambiguous evidence. The wait continues. */
    | {state: 'pending'};

/** Implemented by each chain's primitive account adapter, per operation. */
export interface PrimitiveHumanHooks {
    /** One local proof read of the handed-off tab (the operation's grant, `tab` its 32-hex handle).
     * It never navigates, creates a tab, clicks a sign-in control or restarts a sign-in. A stale
     * handle or a document-changed refusal is `pending`; a removed tab may throw `tab-gone`. */
    humanProof(operation: LocalHotelOperation, tab: string, trigger: HumanProofTrigger, salt: string): Promise<HumanTabEvidence>;
}
