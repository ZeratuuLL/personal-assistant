/** The flight lanes' prepared credential handler: K's existing prepared credential channel over the
 * connector's own pairing store (the identity and worker pin the deliberate joint pairing left in
 * storage). A `credential` frame relayed over a lane is handed to the channel with that lane's own
 * source and its executor's `fillPrepared`; the channel checks the ticket, signatures and use, and
 * clears the unsealed fields on return. Nothing here adds crypto, a store or ticket semantics. */
import type {ChromeApi} from '../chrome/api.js';
import {connectorIdentityStore} from '../hotel/connector/credentials/bootstrap.js';
import {PreparedCredentialChannel} from '../hotel/connector/credentials/prepared.js';
import type {LaneCredentialHandler} from './lanes.js';

export function preparedLaneCredentials(storage: ChromeApi['storage']['local']): LaneCredentialHandler {
  const channel = new PreparedCredentialChannel(connectorIdentityStore(storage));
  return {handle: (frame, lane) => channel.handle(frame, lane)};
}
