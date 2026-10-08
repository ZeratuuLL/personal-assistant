import { createMarriottState, type MarriottAccountBinding } from '../../../../hotel-state/src/marriott.js';
import { validProof, type AccountProof } from '../../../../browser-extension/src/account-protocol.js';
import { hotelBrowserError, readHotelConnection } from '../../browser-connection.js';
import { HotelError } from '../../errors.js';
import { Sessions, validate } from '../../session.js';
export { marriottAccountBindingName, marriottRecoverySuppressionName, marriottPublicRouteName, type MarriottAccountBinding, type MarriottPublicRoute } from '../../../../hotel-state/src/marriott.js';
export const marriottState = createMarriottState(code => new HotelError(code));
export function readMarriottPublicRoute(profile: string, sessions = new Sessions()) {
    validate('marriott', profile);
    return marriottState.readMarriottPublicRoute(sessions.directory('marriott', profile), profile);
}
export function readMarriottAccountBinding(profile: string, sessions = new Sessions()) {
    const route = readMarriottPublicRoute(profile, sessions), binding = marriottState.readMarriottBinding(sessions.directory('marriott', profile), profile);
    if (!binding || binding.transport.profile !== route.transport.profile)
        throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');
    // A stale transport profile must be reported before reading that connection.
    let connection;
    try {
        connection = readHotelConnection(sessions.directory('hilton', route.transport.profile), 'hilton', route.transport.profile);
    }
    catch (error) {
        throw hotelBrowserError(error);
    }
    if (binding.transport.extensionId !== connection.extensionId)
        throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
    return { route, connection, binding };
}
export function establishMarriottAccountBinding(profile: string, proof: AccountProof, sessions = new Sessions()) {
    validate('marriott', profile);
    // Validate proof before accessing route/connection, as in the original caller.
    if (!validProof(proof))
        throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
    const route = readMarriottPublicRoute(profile, sessions);
    let connection;
    try {
        connection = readHotelConnection(sessions.directory('hilton', route.transport.profile), 'hilton', route.transport.profile);
    }
    catch (error) {
        throw hotelBrowserError(error);
    }
    return marriottState.establishMarriottAccountBinding(sessions.directory('marriott', profile), profile, proof, route, connection);
}
export function hasMarriottRecoverySuppression(profile: string, sessions = new Sessions()) {
    validate('marriott', profile);
    return marriottState.hasMarriottRecoverySuppression(sessions.directory('marriott', profile), profile);
}
export function marriottRecoverySuppressed(profile: string, binding: MarriottAccountBinding, sessions = new Sessions()) {
    validate('marriott', profile);
    return marriottState.marriottRecoverySuppressed(sessions.directory('marriott', profile), profile, binding);
}
export function suppressMarriottRecovery(profile: string, binding: MarriottAccountBinding, sessions = new Sessions()) {
    validate('marriott', profile);
    return marriottState.suppressMarriottRecovery(sessions.directory('marriott', profile), profile, binding);
}
export function clearMarriottRecoverySuppression(profile: string, binding: MarriottAccountBinding, sessions = new Sessions()) {
    validate('marriott', profile);
    return marriottState.clearMarriottRecoverySuppression(sessions.directory('marriott', profile), profile, binding);
}
export async function setupMarriottPublicRoute(profile: string, transportSource: string | undefined, transportProfile: string | undefined, sessions = new Sessions()): Promise<string> {
    validate('marriott', profile);
    validate(transportSource, transportProfile);
    if (transportSource !== 'hilton')
        throw new HotelError('HOTEL_BROWSER_UNSUPPORTED');
    try {
        // Validate the already-installed transport directly, never its account binding.
        readHotelConnection(sessions.directory('hilton', transportProfile), 'hilton', transportProfile);
        await sessions.locked('hilton', transportProfile, async (directory) => { readHotelConnection(directory, 'hilton', transportProfile); });
        await sessions.locked('marriott', profile, async (directory) => {
            marriottState.writeMarriottRoute(directory, { version: 1, source: 'marriott', profile, transport: { source: 'hilton', profile: transportProfile } });
        });
        return `Marriott ${profile} uses the existing ordinary Chrome installation ${transportSource}/${transportProfile}. Allow the Hotels extension access to www.marriott.com and keep that Chrome profile running. Route configured; extension code and account verification are unchanged. Searches verify the selected Marriott account. To bind the intended signed-in account, run hotel auth attach --source marriott --profile ${profile}.`;
    }
    catch (e) {
        throw hotelBrowserError(e);
    }
}
