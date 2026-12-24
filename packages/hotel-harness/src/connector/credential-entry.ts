/** The hotel credential path on the browser-primitives build (g0-contract.md section 6), the hotel
 * counterpart of flight-harness/src/account/credential-entry.ts:
 *
 * 1. The provider names the sign-in form's targets and prepares them on its grant
 *    (`credential.prepare`); the extension reports mechanical facts and their digest, which the
 *    provider checks (`AccountDriver.prepareCredential`).
 * 2. The hotel recovery policy reserves the one saved attempt durably (its `CredentialTicket`).
 * 3. The signed worker authorizes the facts against its per-source origin policy and releases the
 *    secret to the extension by sealed one-use ticket (`HotelCredentialChannel`, implemented by K).
 * 4. The extension fills, submits at most once and returns mechanical status only.
 *
 * The ordinary harness never holds the secret or an identifier. */
import type {CredentialTicket} from '../../../browser-extension/src/hotel/connector/pairing.js';
import type {CredentialFacts} from '../../../browser-extension/src/primitives/wire.js';
import type {CredentialStoreUnavailableReason} from '../credentials.js';
import type {ChainSource} from '../sources.js';

/** A provider's prepared entry: the grant's document and the extension's handle for the targets. */
export interface PreparedCredential {document: string; targets: string; facts: CredentialFacts; factsDigest: string}
/** What the harness hands the signed worker for one entry. `ticket` is the reserved attempt the
 * worker binds into its sealed offer (operation owner, attempt, action and correlation IDs). */
export interface HotelCredentialEntryRequest {
    source: ChainSource; profile: string; ticket: CredentialTicket;
    grant: string; document: string; prepared: PreparedCredential;
}
/** The extension's mechanical status, relayed by the worker; `unknown` covers every case where a
 * submission may have been dispatched without confirmation. `unavailable`: the Keychain could not
 * supply the credential (nothing was filled). */
export type HotelCredentialEntryResult =
    | {filled: boolean; submitted: 'dispatched' | 'not-dispatched' | 'unknown'; stage: string}
    | {unavailable: CredentialStoreUnavailableReason};
/** K's side: authorize, seal and deliver one entry. A rejection after the request left counts as
 * an unknown submission. */
export interface HotelCredentialChannel {
    enter(request: HotelCredentialEntryRequest, signal: AbortSignal): Promise<HotelCredentialEntryResult>;
}
