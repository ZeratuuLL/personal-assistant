import { createIhgState } from '../../../../hotel-state/src/ihg.js';
import { readHotelConnection } from '../../browser-connection.js';
import { HotelError } from '../../errors.js';
import { Sessions, validate } from '../../session.js';
export { ihgOrdinaryRouteName, ihgOrdinaryAccountName, ihgRecoverySuppressionName, type IhgBinding as Binding, type IhgRoute as Route } from '../../../../hotel-state/src/ihg.js';
export const { readIhgBinding: readBinding, hasIhgRecoverySuppression, ihgRecoverySuppressed, suppressIhgRecovery, clearIhgRecoverySuppression, writeIhgBinding, writeIhgRoute, fingerprint } = createIhgState(code => new HotelError(code));
const { readIhgOrdinaryRoute: readRoute } = createIhgState(code => new HotelError(code));
export function readIhgOrdinaryRoute(profile: string, sessions = new Sessions()) {
    validate('ihg', profile);
    return readRoute(sessions.directory('ihg', profile), profile);
}
// Read a previously verified ordinary binding for fixed searches/diagnostics.
// This is connection provenance, never a claim that the current session is live.
export function readBoundIhgOrdinaryConnection(profile: string, sessions = new Sessions()) {
    const route = readIhgOrdinaryRoute(profile, sessions), binding = readBinding(sessions.directory('ihg', profile), profile);
    if (!binding)
        throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');
    const connection = readHotelConnection(sessions.directory('hilton', route.transport.profile), 'hilton', route.transport.profile);
    if (fingerprint(connection) !== route.connectionDigest || binding.connectionDigest !== route.connectionDigest)
        throw new HotelError('PROFILE_MISMATCH');
    return { route, connection, binding };
}
export type IhgOrdinaryContext = ReturnType<typeof readBoundIhgOrdinaryConnection>;
