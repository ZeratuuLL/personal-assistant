import type {CredentialChannel} from '../../../flight-harness/src/account/credential-entry.js';
import type {HotelCredentialChannel} from '../../../hotel-harness/src/connector/credential-entry.js';
import type {EntryOptions, PasswordSide} from './types.js';
/** The signed worker's entry through the password extension. A refusal before anything was dispatched
 * is a `not-dispatched` result, not an error. Any other rejection is an unknown outcome. */
export function passwordChannel(side: Pick<PasswordSide, 'installationId' | 'relay'>, options: EntryOptions): CredentialChannel { throw Error('not built'); }
/** The same for a hotel's reserved attempt. */
export function hotelPasswordChannel(side: Pick<PasswordSide, 'installationId' | 'relay'>, options: EntryOptions): HotelCredentialChannel { throw Error('not built'); }
